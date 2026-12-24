/**
 * TOMBO TURBO — regras, física e as pistas (estágios), usadas igual no navegador e no servidor.
 * Cada pista tem um caminho (PATH) feito de retas que viram em curvas de 90 graus. O avanço na
 * pista ("s") é medido ao longo desse caminho: checkpoints, chegada e colocação usam "s".
 * Tudo que se mexe (barras, martelos, bolas, plataformas, pistões, meteoros, piso que pisca,
 * pedras que caem na parede, ventiladores) depende só do relógio da corrida, então todo mundo vê igual.
 * Também tem água (nadar, com correnteza) e paredes de escalar.
 * useStage(k) troca a pista atual (o servidor chama antes de cuidar de cada sala).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TT = factory();
})(this, function () {
  'use strict';

  // ---------- constantes ----------
  const R = 0.45, H = 1.5, HD = 0.6;          // raio, altura em pé, altura no mergulho
  const RUN = 9.2, ACC_G = 60, ACC_A = 20, DEC_G = 38, ACC_ICE = 13, DEC_ICE = 2.6;
  const GRAV = 34, JUMP_V = 12.6, BOUNCE_V = 22, MOLA_V = 19;
  const DIVE_V = 13.5, STEP = 0.45;
  const SWIM_K = 0.66, SWIM_ACC = 26, SWIM_JUMP = 11.5, SWIM_DEPTH = 1.05, CLIMB_V = 5.2;
  const ITEMS = ['turbo', 'mola', 'escudo', 'casca', 'bomba', 'raio'];
  const ITEM_NAMES = { turbo: 'Turbo', mola: 'Super pulo', escudo: 'Escudo', casca: 'Casca', bomba: 'Bomba', raio: 'Choque' };
  const TILE_P = 4.4, TILE_ON = 3.0, TILE_WARN = 2.15;
  const LOW = [0.15, 0.95], HIGH = [1.05, 1.8];
  const BAR_R = 0.42, HAM_R = 1.15, BALL_R = 1.3, BALL_V = 10.5, MET_R = 2.4, FALL_R = 0.85, FALL_V = 9;
  const PI = Math.PI, E = PI / 2, Wd = -PI / 2; // direções: +z = 0, +x = PI/2, -x = -PI/2

  // ---------- montagem das pistas ----------
  function newStage(id, name, theme) {
    return { id, name, theme, PATH: null, BOXES: [], RAMPS: [], MOVERS: [], TILES: [], SWEEPERS: [], HAMMERS: [], PADS: [], ITEM_BOXES: [], CPS: [], SPAWNS: [], LANES: [], METEORS: [], WATER: [], FALLS: [], FANS: [], BALLS: null, FINISH_Z: 0, FINISH_Y: 0, FINISH_W: 0 };
  }
  function mk(st) {
    const box = (x0, x1, y0, y1, z0, z1, c, extra) => { const b = { x0, x1, y0, y1, z0, z1, c }; if (extra) Object.assign(b, extra); st.BOXES.push(b); return b; };
    const row = (z, y, xs) => { for (const x of xs) st.ITEM_BOXES.push({ x, y, z }); };
    const col = (x, y, zs) => { for (const z of zs) st.ITEM_BOXES.push({ x, y, z }); };
    const tileGrid = (x0, z0, cols, rows, y, size, seed) => {
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
        const i = st.TILES.length + seed;
        const tx = x0 + c * size + 0.2, tz = z0 + r * size + 0.2;
        st.TILES.push({ x0: tx, x1: tx + size - 0.4, y0: y - 0.6, y1: y, z0: tz, z1: tz + size - 0.4, ph: ((i * 7919 + r * 131) % 97) / 97 * TILE_P });
      }
    };
    const sweeper = (cx, cz, top, L, w, arms) => {
      st.SWEEPERS.push({ cx, cz, top, L, w, arms });
      box(cx - 0.85, cx + 0.85, top, top + 2.4, cz - 0.85, cz + 0.85, 'x'); // pilar sólido
    };
    // água: superfície em y, fundo bem abaixo, bordas baixas nas laterais (lado = 'x' ou 'z')
    const water = (x0, x1, z0, z1, y, cx, cz, side) => {
      st.WATER.push({ x0, x1, z0, z1, y, cx: cx || 0, cz: cz || 0 });
      box(x0, x1, y - 5, y - 4.5, z0, z1, 'p');
      if (side === 'x') { box(x0, x1, y - 5, y + 0.8, z0 - 0.6, z0, 'w'); box(x0, x1, y - 5, y + 0.8, z1, z1 + 0.6, 'w'); }
      else { box(x0 - 0.6, x0, y - 5, y + 0.8, z0, z1, 'w'); box(x1, x1 + 0.6, y - 5, y + 0.8, z0, z1, 'w'); }
    };
    // parede de escalar (o topo também é chão)
    const climb = (x0, x1, y0, y1, z0, z1) => box(x0, x1, y0, y1, z0, z1, 'cl', { cl: 1 });
    const spawns = () => { for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) st.SPAWNS.push({ x: -6 + c * 4 + (r % 2) * 1.2, z: 5 - r * 2.6 }); };
    return { box, row, col, tileGrid, sweeper, water, climb, spawns };
  }
  const ARMS2 = [[0, 0], [Math.PI, 0]];
  const ARMS4 = [[0, 0], [Math.PI / 2, 1], [Math.PI, 0], [Math.PI * 1.5, 1]];
  const ARMS3 = [[0, 0], [Math.PI * 2 / 3, 0], [Math.PI * 4 / 3, 0]];
  const XS5 = [-8, -4, 0, 4, 8];
  const around = (c, d) => [c - 2 * d, c - d, c, c + d, c + 2 * d];

  // ===== Estágio 1: Ilhas do Céu =====
  const S1 = newStage(0, 'Ilhas do Céu', 'ceu');
  {
    const { box, row, tileGrid, sweeper, spawns } = mk(S1);
    box(-10, 10, -1.5, 0, -6, 18, 'a');          // largada
    box(-10, 10, 2.5, 4, 34, 44, 'b');           // patamar 1
    box(-12, 12, 2.5, 4, 44, 82, 'c');           // praça das barras
    box(-10, 10, 2.5, 4, 106, 114, 'b');         // checkpoint 2
    box(-2.5, 2.5, 3.2, 4, 114, 152, 'd');       // ponte dos martelos
    box(-10, 10, 2.5, 4, 178, 192, 'b');         // checkpoint 3 (molas)
    box(-10, 10, 4, 10, 192, 200, 'e');          // paredão / topo
    box(-12, 12, 16.5, 18, 244, 274, 'f');       // reta final
    box(-10.6, -10, 0, 0.8, -6, 18, 'w'); box(10, 10.6, 0, 0.8, -6, 18, 'w');
    box(-12.6, -12, 18, 18.8, 244, 274, 'w'); box(12, 12.6, 18, 18.8, 244, 274, 'w');
    box(-12, 12, 18, 19.2, 273.4, 274, 'w');
    S1.RAMPS.push({ x0: -8, x1: 8, z0: 18, z1: 34, ya: 0, yb: 4, c: 'r' }, { x0: -7, x1: 7, z0: 200, z1: 244, ya: 10, yb: 18, c: 'r2' });
    S1.MOVERS.push(
      { x0: -2.6, x1: 2.6, y0: 3.2, y1: 4, z0: 154, z1: 160, ax: 5, w: 1.15, ph: 0 },
      { x0: -2.6, x1: 2.6, y0: 3.2, y1: 4, z0: 162, z1: 168, ax: 5, w: 1.0, ph: 2.1 },
      { x0: -2.6, x1: 2.6, y0: 3.2, y1: 4, z0: 170, z1: 176, ax: 5, w: 1.45, ph: 4.0 });
    tileGrid(-9, 82, 6, 8, 4, 3, 0);
    sweeper(0, 53, 4, 11.6, 0.85, ARMS2);
    sweeper(0, 72, 4, 11.6, -0.68, ARMS4);
    sweeper(0, 256, 18, 11.6, 1.0, ARMS3);
    for (const [pz, w, ph] of [[121, 2.0, 0], [129, 2.0, 1.6], [137, 2.2, 3.3], [145, 1.9, 4.7]]) S1.HAMMERS.push({ px: 0, py: 12, pz, L: 7, A: 1.12, w, ph, fy: 4 });
    S1.BALLS = { ramp: 1, lanes: [{ x: -4.4, P: 2.7, ph: 0.3 }, { x: 0, P: 3.2, ph: 1.4 }, { x: 4.4, P: 2.4, ph: 0.9 }], low: 10 };
    S1.PADS.push(
      { k: 'speed', x0: -7, x1: -3, z0: 10, z1: 15, y: 0 }, { k: 'speed', x0: 3, x1: 7, z0: 10, z1: 15, y: 0 },
      { k: 'speed', x0: -2, x1: 2, z0: 36, z1: 39, y: 4 }, { k: 'speed', x0: -1.6, x1: 1.6, z0: 116, z1: 119, y: 4 },
      { k: 'bounce', x0: -8, x1: -4, z0: 186.5, z1: 192, y: 4 }, { k: 'bounce', x0: -2, x1: 2, z0: 186.5, z1: 192, y: 4 },
      { k: 'bounce', x0: 4, x1: 8, z0: 186.5, z1: 192, y: 4 }, { k: 'speed', x0: -3, x1: 3, z0: 246, z1: 250, y: 18 },
      { k: 'conv', x0: -12, x1: -8, z0: 44, z1: 82, y: 4, c: -3.5 }, { k: 'conv', x0: 8, x1: 12, z0: 44, z1: 82, y: 4, c: -3.5 }, { k: 'conv', x0: -12, x1: -7, z0: 252, z1: 273, y: 18, c: -3.5 }, { k: 'conv', x0: 7, x1: 12, z0: 252, z1: 273, y: 18, c: -3.5 });
    row(41, 5.3, XS5); row(110, 5.3, XS5); row(182.5, 5.3, XS5); row(196, 11.3, XS5);
    S1.CPS.push({ z: -99, x: 0, y: 0, sz: 2 }, { z: 44, x: 0, y: 4, sz: 46.5 }, { z: 106, x: 0, y: 4, sz: 109 }, { z: 178, x: 0, y: 4, sz: 181 }, { z: 192, x: 0, y: 10, sz: 195.5 }, { z: 244, x: 0, y: 18, sz: 246.5 });
    S1.LANES.push({ z0: 112, z1: 154, x: 0 });
    S1.FINISH_Z = 266; S1.FINISH_Y = 18;
    spawns();
  }

  // ===== Estágio 2: Vulcão Pula-Pula =====
  const S2 = newStage(1, 'Vulcão Pula-Pula', 'vulcao');
  {
    const { box, row, sweeper, spawns } = mk(S2);
    box(-10, 10, -1.5, 0, -6, 18, 'a');
    box(-10.6, -10, 0, 0.8, -6, 18, 'w'); box(10, 10.6, 0, 0.8, -6, 18, 'w');
    box(-10, 10, -1.5, 0, 18, 50, 'c');          // corredor dos pistões
    box(-10, 10, -1.5, 0, 50, 58, 'b');          // checkpoint 1
    // pedras sobre a lava
    box(-3.8, -0.2, -1.2, 0, 60, 63.6, 'd');
    box(0.5, 4.1, -1.2, 0, 71.2, 74.8, 'd');
    box(-4, -0.4, -1.2, 0, 88, 91.6, 'd');
    S2.MOVERS.push({ x0: -1.8, x1: 1.8, y0: -1.2, y1: 0, z0: 65.6, z1: 69.2, ax: 3.5, w: 1.0, ph: 0 });
    S2.MOVERS.push({ x0: -1.8, x1: 1.8, y0: -1.2, y1: 0, z0: 82.4, z1: 86, ax: 4, w: 0.85, ph: 2 });
    S2.TILES.push({ x0: -1.8, x1: 1.8, y0: -0.6, y1: 0, z0: 76.8, z1: 80.4, ph: 0.7 });
    box(-10, 10, -1.5, 0, 93.6, 101.6, 'b');     // checkpoint 2
    box(-10, 10, -1.5, 0, 101.6, 138, 'c');      // campo de meteoros
    box(-12, 12, 6.5, 8, 172, 206, 'f');         // topo
    box(-12.6, -12, 8, 8.8, 172, 206, 'w'); box(12, 12.6, 8, 8.8, 172, 206, 'w'); box(-12, 12, 8, 9.2, 205.4, 206, 'w');
    S2.RAMPS.push({ x0: -7, x1: 7, z0: 138, z1: 172, ya: 0, yb: 8, c: 'r2' });
    // pistões que saem das laterais
    for (const [z, side, ph] of [[24, -1, 0], [30, 1, 1.4], [36, -1, 2.8], [36, 1, 0.6], [44, 1, 2.0], [44, -1, 3.6]]) {
      const x0 = side < 0 ? -11 : 6, x1 = side < 0 ? -6 : 11;
      S2.MOVERS.push({ x0, x1, y0: 0, y1: 1.7, z0: z, z1: z + 2.4, ax: -side * 5.6, w: 1.5, ph, pu: 1, kn: 1 });
    }
    S2.PADS.push({ k: 'conv', x0: -10, x1: -6, z0: 18, z1: 50, y: 0, c: -4 }, { k: 'conv', x0: 6, x1: 10, z0: 18, z1: 50, y: 0, c: -4 });
    S2.PADS.push({ k: 'speed', x0: -2, x1: 2, z0: 10, z1: 15, y: 0 }, { k: 'speed', x0: -3, x1: 3, z0: 176, z1: 180, y: 8 });
    sweeper(0, 120, 0, 9.6, 0.9, ARMS2);
    sweeper(0, 188, 8, 11.6, -0.95, ARMS4);
    S2.METEORS.push({ x0: -9, x1: 9, z0: 104, z1: 131, y: 0, n: 7, P: 2.6 });
    S2.BALLS = { ramp: 0, lanes: [{ x: -4.4, P: 2.5, ph: 0.2 }, { x: 0, P: 2.9, ph: 1.2 }, { x: 4.4, P: 2.2, ph: 0.6 }], low: 0 };
    row(54, 1.3, XS5); row(97.6, 1.3, XS5); row(176, 9.3, XS5);
    S2.CPS.push({ z: -99, x: 0, y: 0, sz: 2 }, { z: 50, x: 0, y: 0, sz: 53 }, { z: 93.6, x: 0, y: 0, sz: 96.5 }, { z: 134.5, x: 0, y: 0, sz: 136 }, { z: 172, x: 0, y: 8, sz: 174.5 });
    S2.LANES.push({ z0: 18, z1: 50, x: 0 });
    S2.FINISH_Z = 198; S2.FINISH_Y = 8;
    spawns();
  }

  // ===== Estágio 3: Geleira Escorregadia =====
  const S3 = newStage(2, 'Geleira Escorregadia', 'gelo');
  {
    const { box, row, tileGrid, sweeper, spawns } = mk(S3);
    box(-10, 10, -1.5, 0, -6, 18, 'a');
    box(-10.6, -10, 0, 0.8, -6, 18, 'w'); box(10, 10.6, 0, 0.8, -6, 18, 'w');
    box(-12, 12, -1.5, 0, 18, 56, 'c');          // lago congelado
    box(-10, 10, -1.5, 0, 56, 62, 'b');          // checkpoint 1
    box(-10, 10, -1, 6, 68, 78, 'e');            // patamar alto
    box(-10, 10, 4.5, 6, 102, 110, 'b');         // checkpoint 3
    box(-12, 12, 12.5, 14, 150, 182, 'f');       // topo
    box(-12.6, -12, 14, 14.8, 150, 182, 'w'); box(12, 12.6, 14, 14.8, 150, 182, 'w'); box(-12, 12, 14, 15.2, 181.4, 182, 'w');
    for (const [x, ph] of [[-6, 0], [0, 2.1], [6, 4.2]]) S3.MOVERS.push({ x0: x - 2, x1: x + 2, y0: -0.8, y1: 0, z0: 62, z1: 68, ay: 6, w: 0.95, ph, pu: 1, el: 1 });
    tileGrid(-9, 78, 6, 8, 6, 3, 17);
    S3.RAMPS.push({ x0: -7, x1: 7, z0: 110, z1: 150, ya: 6, yb: 14, c: 'r2' });
    S3.PADS.push({ k: 'ice', x0: -12, x1: 12, z0: 18, z1: 56, y: 0 });
    S3.PADS.push({ k: 'speed', x0: -2, x1: 2, z0: 10, z1: 15, y: 0 }, { k: 'speed', x0: -3, x1: 3, z0: 152, z1: 155, y: 14 }, { k: 'speed', x0: -6, x1: -2, z0: 103, z1: 107, y: 6 }, { k: 'speed', x0: 2, x1: 6, z0: 103, z1: 107, y: 6 });
    sweeper(0, 30, 0, 11.6, 0.75, ARMS2);
    sweeper(0, 46, 0, 11.6, -0.7, ARMS4);
    sweeper(0, 164, 14, 11.6, 0.95, ARMS3);
    S3.BALLS = { ramp: 0, lanes: [{ x: -4.4, P: 2.6, ph: 0.4 }, { x: 0, P: 3.0, ph: 1.6 }, { x: 4.4, P: 2.3, ph: 0.8 }], low: 6, snow: 1 };
    row(59, 1.3, XS5); row(74, 7.3, XS5); row(106, 7.3, XS5);
    S3.CPS.push({ z: -99, x: 0, y: 0, sz: 2 }, { z: 56, x: 0, y: 0, sz: 58.5 }, { z: 68, x: 0, y: 6, sz: 72 }, { z: 102, x: 0, y: 6, sz: 105 }, { z: 150, x: 0, y: 14, sz: 152.5 });
    S3.FINISH_Z = 174; S3.FINISH_Y = 14;
    spawns();
  }

  // ===== Estágio 4: Selva do Rio (nadar, escalar, curvas) =====
  // caminho: +z até z150, vira para +x até x90, vira para +z até o fim
  const S4 = newStage(3, 'Selva do Rio', 'selva');
  {
    const { box, row, col, tileGrid, sweeper, water, climb, spawns } = mk(S4);
    S4.PATH = [[0, -6], [0, 150], [90, 150], [90, 300]];
    box(-10, 10, -1.5, 0, -6, 18, 'a');
    box(-10.6, -10, 0, 0.8, -6, 18, 'w'); box(10, 10.6, 0, 0.8, -6, 18, 'w');
    box(-12, 12, -5.4, 0, 18, 30, 'c');          // margem
    water(-12, 12, 30, 74, -0.4, -2.0, 0);       // rio com correnteza para o lado
    S4.MOVERS.push({ x0: -2.2, x1: 2.2, y0: -0.9, y1: -0.1, z0: 34, z1: 36, ax: 7, w: 0.7, ph: 0, log: 1 });
    S4.MOVERS.push({ x0: -2.2, x1: 2.2, y0: -0.9, y1: -0.1, z0: 60, z1: 62, ax: -7, w: 0.6, ph: 1.5, log: 1 });
    sweeper(0, 47, -0.7, 10.5, 0.55, ARMS2);     // tronco que gira na água: pule!
    S4.RAMPS.push({ x0: -4, x1: 4, z0: 66, z1: 74, ya: -2.6, yb: 0, c: 'r' }); // rampa para sair nadando
    box(-12, 12, -5.4, 0, 74, 86, 'b');          // checkpoint 1
    box(-10, 10, -1.5, 0, 86, 98, 'c');
    climb(-10, 10, -1.5, 7, 98, 104);            // paredão de escalar
    for (const [x, P, ph] of [[-6, 2.6, 0], [-2, 3.0, 1.1], [2, 2.4, 0.5], [6, 2.8, 1.9]]) S4.FALLS.push({ x, z: 97.1, y0: 0, y1: 8.6, P, ph, nx: 0, nz: -1 });
    box(-10, 10, 5.5, 7, 104, 140, 'e');         // topo
    sweeper(0, 122, 7, 9.6, 0.8, ARMS4);
    box(-10, 10, 5.5, 7, 140, 160, 'b');         // curva 1
    // reta para +x
    box(10, 20, 5.5, 7, 140, 160, 'c');
    tileGrid(20, 141, 8, 6, 7, 3, 5);            // piso que pisca
    box(44, 52, 5.5, 7, 140, 160, 'b');          // checkpoint 3
    S4.RAMPS.push({ x0: 52, x1: 80, z0: 143, z1: 157, ya: 7, yb: 13, c: 'r2', ax: 'x' });
    S4.FANS.push({ x0: 55, x1: 63, z0: 143, z1: 157, y0: 6, y1: 16, fx: 0, fz: 5, P: 3.4, on: 1.8, ph: 0 });
    S4.FANS.push({ x0: 68, x1: 76, z0: 143, z1: 157, y0: 6, y1: 16, fx: 0, fz: -5, P: 3.4, on: 1.8, ph: 1.7 });
    box(80, 100, 11.5, 13, 140, 160, 'b');       // curva 2
    // reta final para +z
    box(80, 100, 11.5, 13, 160, 170, 'c');
    box(87.5, 92.5, 12.2, 13, 170, 206, 'd');    // ponte dos martelos
    for (const [pz, w, ph] of [[177, 2.0, 0.4], [185, 2.1, 2.0], [193, 1.9, 3.5], [201, 2.2, 5.0]]) S4.HAMMERS.push({ px: 90, py: 21, pz, L: 7, A: 1.12, w, ph, fy: 13 });
    S4.LANES.push({ z0: 168, z1: 206, x: 90 });
    box(80, 100, 7.6, 13, 206, 214, 'b');        // checkpoint 4
    water(80, 100, 214, 248, 12.6, 0, -1.6);     // lagoa contra a correnteza
    S4.MOVERS.push({ x0: 87.8, x1: 92.2, y0: 11.7, y1: 12.5, z0: 222, z1: 224, ax: 6, w: 0.65, ph: 0.6, log: 1 });
    S4.MOVERS.push({ x0: 87.8, x1: 92.2, y0: 11.7, y1: 12.5, z0: 234, z1: 236, ax: -6, w: 0.75, ph: 2.4, log: 1 });
    S4.RAMPS.push({ x0: 86, x1: 94, z0: 240, z1: 248, ya: 10, yb: 13, c: 'r' });
    box(80, 100, 7.6, 13, 248, 262, 'c');
    box(78, 102, 11.5, 13, 262, 292, 'f');       // chegada
    box(77.4, 78, 13, 13.8, 262, 292, 'w'); box(102, 102.6, 13, 13.8, 262, 292, 'w'); box(78, 102, 13, 14.2, 291.4, 292, 'w');
    sweeper(90, 271, 13, 11.6, 0.95, ARMS3);
    S4.PADS.push({ k: 'speed', x0: -2, x1: 2, z0: 10, z1: 15, y: 0 }, { k: 'speed', x0: -3, x1: 3, z0: 20, z1: 25, y: 0 }, { k: 'speed', x0: 87, x1: 93, z0: 251, z1: 255, y: 13 });
    S4.PADS.push({ k: 'conv', x0: -10, x1: -5, z0: 86, z1: 97, y: 0, c: -3.5 }, { k: 'conv', x0: 5, x1: 10, z0: 86, z1: 97, y: 0, c: -3.5 }, { k: 'speed', x0: -2, x1: 2, z0: 88, z1: 92, y: 0 });
    S4.PADS.push({ k: 'speed', x0: -7, x1: -3, z0: 106, z1: 110, y: 7 }, { k: 'speed', x0: 3, x1: 7, z0: 106, z1: 110, y: 7 }, { k: 'conv', x0: 87, x1: 93, z0: 160, z1: 169, y: 13, c: 4 });
    S4.PADS.push({ k: 'conv', x0: 78, x1: 83, z0: 262, z1: 291, y: 13, c: -3.5 }, { k: 'conv', x0: 97, x1: 102, z0: 262, z1: 291, y: 13, c: -3.5 });
    row(26, 1.3, XS5); row(80, 1.3, XS5); row(110, 8.3, XS5); col(48, 8.3, around(150, 4)); row(210, 14.3, around(90, 4)); row(258, 14.3, around(90, 4));
    S4.CPS.push(
      { s: -99, px: 0, pz: 2, y: 0 }, { s: 74, px: 0, pz: 79, y: 0 }, { s: 104, px: 0, pz: 107, y: 7 },
      { s: 194, px: 48, pz: 150, y: 7, yaw: E, w: 20 }, { s: 296, px: 90, pz: 210, y: 13 }, { s: 338, px: 90, pz: 252, y: 13 });
    S4.FINISH_Z = 370; S4.FINISH_Y = 13; S4.FINISH_W = 24;
    spawns();
  }

  // ===== Estágio 5: Praia Pirata =====
  // caminho: +z até z90, -x até x-80, +z até z210, +x até x-10, +z até o fim
  const S5 = newStage(4, 'Praia Pirata', 'praia');
  {
    const { box, row, col, tileGrid, sweeper, water, climb, spawns } = mk(S5);
    S5.PATH = [[0, -6], [0, 90], [-80, 90], [-80, 210], [-10, 210], [-10, 300]];
    box(-10, 10, -1.5, 0, -6, 18, 'a');
    box(-10.6, -10, 0, 0.8, -6, 18, 'w'); box(10, 10.6, 0, 0.8, -6, 18, 'w');
    box(-10, 10, -1.5, 0, 18, 24, 'c');
    S5.RAMPS.push({ x0: -7, x1: 7, z0: 24, z1: 54, ya: 0, yb: 6, c: 'r' }); // rampa dos barris
    S5.BALLS = { ramp: 0, lanes: [{ x: -4.4, P: 2.6, ph: 0.3 }, { x: 0, P: 3.1, ph: 1.3 }, { x: 4.4, P: 2.3, ph: 0.8 }], low: 0, barrel: 1 };
    box(-10, 10, 4.5, 6, 54, 80, 'f');           // convés
    for (const [z, side, ph] of [[60, -1, 0], [66, 1, 1.3], [72, -1, 2.6], [72, 1, 0.4]]) {
      const x0 = side < 0 ? -11 : 6, x1 = side < 0 ? -6 : 11;
      S5.MOVERS.push({ x0, x1, y0: 6, y1: 7.7, z0: z, z1: z + 2.4, ax: -side * 5.6, w: 1.5, ph, pu: 1, kn: 1 });
    }
    box(-10, 10, 4.5, 6, 80, 100, 'b');          // curva 1
    // reta para -x: pranchas sobre o mar
    box(-18, -10, 4.5, 6, 80, 100, 'c');
    box(-23.6, -20, 4.8, 6, 88, 92, 'd');
    S5.MOVERS.push({ x0: -29.2, x1: -25.6, y0: 4.8, y1: 6, z0: 88.2, z1: 91.8, az: 3.5, w: 1.0, ph: 0 });
    box(-34.8, -31.2, 4.8, 6, 85.4, 89, 'd');
    S5.TILES.push({ x0: -40.4, x1: -36.8, y0: 5.4, y1: 6, z0: 88.2, z1: 91.8, ph: 1.1 });
    S5.MOVERS.push({ x0: -46, x1: -42.4, y0: 4.8, y1: 6, z0: 88.2, z1: 91.8, az: -4, w: 0.85, ph: 2 });
    box(-51.6, -48, 4.8, 6, 90.6, 94.2, 'd');
    box(-90, -53.6, 4.5, 6, 80, 100, 'b');       // checkpoint + curva 2
    // reta para +z: desce até a lagoa
    S5.RAMPS.push({ x0: -87, x1: -73, z0: 100, z1: 112, ya: 6, yb: 1, c: 'r2' });
    box(-92, -68, -4.4, 1, 112, 118, 'c');
    water(-92, -68, 118, 156, 0.6, 2.2, 0);      // lagoa com correnteza
    S5.MOVERS.push({ x0: -82.2, x1: -77.8, y0: 0.1, y1: 0.9, z0: 125, z1: 127, ax: 7.5, w: 0.6, ph: 0, log: 1 });
    S5.MOVERS.push({ x0: -82.2, x1: -77.8, y0: 0.1, y1: 0.9, z0: 145, z1: 147, ax: -7.5, w: 0.7, ph: 2.2, log: 1 });
    sweeper(-80, 136, 0.3, 10.5, -0.55, ARMS2);
    S5.RAMPS.push({ x0: -84, x1: -76, z0: 150, z1: 156, ya: -1.6, yb: 1, c: 'r' });
    box(-92, -68, -4.4, 1, 156, 166, 'b');       // checkpoint
    box(-90, -70, -0.5, 1, 166, 176, 'c');
    climb(-90, -70, -0.5, 8, 176, 182);          // mastro de escalar
    for (const [x, P, ph] of [[-86, 2.5, 0.2], [-82, 2.9, 1.4], [-78, 2.3, 0.7], [-74, 2.7, 2.0]]) S5.FALLS.push({ x, z: 175.1, y0: 1, y1: 9.6, P, ph, nx: 0, nz: -1 });
    box(-90, -70, 6.5, 8, 182, 220, 'e');        // topo + curva 3
    // reta para +x: convés com balas de canhão
    box(-70, -20, 6.5, 8, 200, 220, 'f');
    sweeper(-58, 210, 8, 9.6, 0.85, ARMS2);
    S5.METEORS.push({ x0: -48, x1: -24, z0: 202, z1: 218, y: 8, n: 5, P: 2.8 });
    box(-20, 0, 6.5, 8, 200, 220, 'b');          // curva 4
    // reta final
    box(-20, 0, 6.5, 8, 220, 232, 'c');
    box(-20, 0, 8, 14, 232, 240, 'e');           // paredão das molas
    box(-22, 2, 12.5, 14, 240, 300, 'f');
    box(-22.6, -22, 14, 14.8, 240, 300, 'w'); box(2, 2.6, 14, 14.8, 240, 300, 'w'); box(-22, 2, 14, 15.2, 299.4, 300, 'w');
    sweeper(-10, 262, 14, 11.6, 0.95, ARMS3);
    S5.PADS.push({ k: 'speed', x0: -2, x1: 2, z0: 10, z1: 15, y: 0 }, { k: 'speed', x0: -13, x1: -7, z0: 244, z1: 248, y: 14 });
    S5.PADS.push({ k: 'conv', x0: -3, x1: 3, z0: 54, z1: 80, y: 6, c: 4 }, { k: 'speed', x0: -84, x1: -76, z0: 168, z1: 173, y: 1 }, { k: 'speed', x0: -86, x1: -82, z0: 186, z1: 190, y: 8 }, { k: 'speed', x0: -78, x1: -74, z0: 186, z1: 190, y: 8 });
    S5.PADS.push({ k: 'conv', x0: -22, x1: -17, z0: 250, z1: 299, y: 14, c: -3.5 }, { k: 'conv', x0: -3, x1: 2, z0: 250, z1: 299, y: 14, c: -3.5 });
    S5.PADS.push({ k: 'bounce', x0: -18, x1: -14, z0: 226, z1: 232, y: 8 }, { k: 'bounce', x0: -12, x1: -8, z0: 226, z1: 232, y: 8 }, { k: 'bounce', x0: -6, x1: -2, z0: 226, z1: 232, y: 8 });
    row(21, 1.3, XS5); row(57, 7.3, XS5); col(-14, 7.3, around(90, 4)); col(-57, 7.3, around(90, 4));
    row(115, 2.3, around(-80, 4)); row(161, 2.3, around(-80, 4)); row(190, 9.3, around(-80, 4)); col(-66, 9.3, around(210, 4)); row(222, 9.3, around(-10, 4));
    S5.CPS.push(
      { s: -99, px: 0, pz: 2, y: 0 }, { s: 54, px: 0, pz: 57, y: 6 }, { s: 143.6, px: -58, pz: 90, y: 6, yaw: Wd, w: 20 },
      { s: 236, px: -80, pz: 161, y: 1, w: 24 }, { s: 262, px: -80, pz: 186, y: 8 }, { s: 350, px: -10, pz: 210, y: 8, w: 20 }, { s: 382, px: -10, pz: 244, y: 14 });
    S5.FINISH_Z = 434; S5.FINISH_Y = 14; S5.FINISH_W = 24;
    spawns();
  }

  // ===== Estágio 6: Fábrica de Doces =====
  // caminho: +z até z80, +x até x70, +z até z170, -x até x0, +z até o fim
  const S6 = newStage(5, 'Fábrica de Doces', 'doce');
  {
    const { box, row, col, tileGrid, sweeper, water, climb, spawns } = mk(S6);
    S6.PATH = [[0, -6], [0, 80], [70, 80], [70, 170], [0, 170], [0, 300]];
    box(-10, 10, -1.5, 0, -6, 18, 'a');
    box(-10.6, -10, 0, 0.8, -6, 18, 'w'); box(10, 10.6, 0, 0.8, -6, 18, 'w');
    box(-8, 8, -1.5, 0, 18, 58, 'c');            // ponte do vento (sem grade!)
    S6.FANS.push({ x0: -8, x1: 8, z0: 24, z1: 36, y0: -1, y1: 5, fx: 5, fz: 0, P: 3.2, on: 1.7, ph: 0 });
    S6.FANS.push({ x0: -8, x1: 8, z0: 44, z1: 56, y0: -1, y1: 5, fx: -5, fz: 0, P: 3.2, on: 1.7, ph: 1.6 });
    box(-10, 10, -1.5, 0, 58, 70, 'c');
    sweeper(0, 64, 0, 9.6, 0.8, ARMS2);
    box(-10, 10, -1.5, 0, 70, 90, 'b');          // curva 1
    // reta para +x: parede de doce
    box(10, 30, -1.5, 0, 70, 90, 'c');
    climb(30, 36, -1.5, 7, 70, 90);
    for (const [z, P, ph] of [[74, 2.6, 0.3], [78, 2.2, 1.2], [82, 2.9, 0.6], [86, 2.4, 1.8]]) S6.FALLS.push({ x: 29.1, z, y0: 0, y1: 8.6, P, ph, nx: -1, nz: 0 });
    box(36, 60, 5.5, 7, 70, 90, 'e');
    for (const [x, side, ph] of [[42, -1, 0], [48, 1, 1.4], [54, -1, 2.8], [54, 1, 0.6]]) {
      const z0 = side < 0 ? 69 : 86, z1 = side < 0 ? 74 : 91;
      S6.MOVERS.push({ x0: x, x1: x + 2.4, y0: 7, y1: 8.7, z0, z1, az: -side * 5.6, w: 1.5, ph, pu: 1, kn: 1 });
    }
    box(60, 80, 5.5, 7, 70, 90, 'b');            // curva 2
    // reta para +z: desce e nada no rio de chocolate
    S6.RAMPS.push({ x0: 63, x1: 77, z0: 90, z1: 110, ya: 7, yb: 0, c: 'r2' });
    box(58, 82, -5.4, 0, 110, 118, 'c');
    water(58, 82, 118, 156, -0.4, 0, -1.6);
    S6.MOVERS.push({ x0: 67.8, x1: 72.2, y0: -0.9, y1: -0.1, z0: 126, z1: 128, ax: 7, w: 0.65, ph: 0.4, log: 1 });
    S6.MOVERS.push({ x0: 67.8, x1: 72.2, y0: -0.9, y1: -0.1, z0: 144, z1: 146, ax: -7, w: 0.6, ph: 2.0, log: 1 });
    sweeper(70, 136, -0.7, 10.5, 0.5, ARMS2);
    S6.RAMPS.push({ x0: 66, x1: 74, z0: 150, z1: 156, ya: -2.6, yb: 0, c: 'r' });
    box(58, 82, -5.4, 0, 156, 180, 'b');         // curva 3
    // reta para -x: elevadores e piso que pisca
    box(50, 58, -1.5, 0, 160, 180, 'c');
    for (const [z, ph] of [[164, 0], [170, 2.1], [176, 4.2]]) S6.MOVERS.push({ x0: 44, x1: 50, y0: -0.8, y1: 0, z0: z - 2, z1: z + 2, ay: 6, w: 0.95, ph, pu: 1, el: 1 });
    box(28, 44, -1, 6, 160, 180, 'e');
    tileGrid(10, 161, 6, 6, 6, 3, 9);
    box(-10, 10, 4.5, 6, 160, 180, 'b');         // curva 4
    // reta final
    box(-10, 10, 4.5, 6, 180, 212, 'c');
    S6.METEORS.push({ x0: -9, x1: 9, z0: 183, z1: 209, y: 6, n: 6, P: 2.7 });
    box(-10, 10, 4.5, 6, 212, 216, 'b');
    S6.RAMPS.push({ x0: -7, x1: 7, z0: 216, z1: 246, ya: 6, yb: 13, c: 'r2' });
    S6.BALLS = { ramp: S6.RAMPS.length - 1, lanes: [{ x: -4.4, P: 2.5, ph: 0.5 }, { x: 0, P: 2.8, ph: 1.5 }, { x: 4.4, P: 2.2, ph: 0.9 }], low: 6, gum: 1 };
    box(-12, 12, 11.5, 13, 246, 290, 'f');
    box(-12.6, -12, 13, 13.8, 246, 290, 'w'); box(12, 12.6, 13, 13.8, 246, 290, 'w'); box(-12, 12, 13, 14.2, 289.4, 290, 'w');
    sweeper(0, 262, 13, 11.6, -0.9, ARMS4);
    S6.PADS.push({ k: 'speed', x0: -2, x1: 2, z0: 10, z1: 15, y: 0 }, { k: 'speed', x0: -3, x1: 3, z0: 249, z1: 253, y: 13 });
    S6.PADS.push({ k: 'conv', x0: -2, x1: 2, z0: 18, z1: 58, y: 0, c: 4 }, { k: 'speed', x0: -7, x1: -3, z0: 181, z1: 185, y: 6 }, { k: 'speed', x0: 3, x1: 7, z0: 181, z1: 185, y: 6 });
    S6.PADS.push({ k: 'conv', x0: -12, x1: -7, z0: 254, z1: 289, y: 13, c: -3.5 }, { k: 'conv', x0: 7, x1: 12, z0: 254, z1: 289, y: 13, c: -3.5 }, { k: 'conv', x0: 64, x1: 76, z0: 110, z1: 118, y: 0, c: 3 });
    row(14, 1.3, [-8, -4, 0, 4, 8].map((x) => x * 0.75)); col(16, 1.3, around(80, 4)); col(40, 8.3, around(80, 4)); row(114, 1.3, around(70, 4));
    col(54, 1.3, around(170, 4)); col(33, 7.3, around(170, 4)); row(185, 7.3, XS5); row(214, 7.3, XS5);
    S6.CPS.push(
      { s: -99, px: 0, pz: 2, y: 0 }, { s: 58, px: 0, pz: 61, y: 0 }, { s: 116, px: 40, pz: 80, y: 7, yaw: E, w: 20 },
      { s: 180, px: 70, pz: 114, y: 0, w: 24 }, { s: 226, px: 70, pz: 166, y: 0, w: 24 }, { s: 266, px: 38, pz: 170, y: 6, yaw: Wd, w: 20 },
      { s: 300, px: 0, pz: 172, y: 6, w: 20 }, { s: 352, px: 0, pz: 214, y: 6 }, { s: 386, px: 0, pz: 249, y: 13 });
    S6.FINISH_Z = 418; S6.FINISH_Y = 13; S6.FINISH_W = 24;
    spawns();
  }

  const STAGES = [S1, S2, S3, S4, S5, S6];

  // caminho de cada pista e checkpoints no formato novo
  for (const st of STAGES) {
    if (!st.PATH) st.PATH = [[0, -6], [0, st.FINISH_Z + 30]];
    st.SEG = []; let acc = st.PATH[0][1];
    for (let i = 0; i + 1 < st.PATH.length; i++) {
      const [ax, az] = st.PATH[i], [bx, bz] = st.PATH[i + 1], L = Math.hypot(bx - ax, bz - az);
      st.SEG.push({ ax, az, bx, bz, fx: (bx - ax) / L, fz: (bz - az) / L, L, s0: acc });
      acc += L;
    }
    st.PLEN = acc;
    for (const c of st.CPS) {
      if (c.s === undefined) { c.s = c.z; c.px = c.x; c.pz = c.sz; }
      if (c.yaw === undefined) c.yaw = 0;
    }
  }

  // ---------- pista atual ----------
  let ST = S1, BOXES, RAMPS, MOVERS, TILES, SWEEPERS, HAMMERS, PADS, CPS, METEORS, WATER, FALLS, FANS, SEG, BALLS, BALL_RAMP, BALL_LEN, FINISH_Z, FINISH_Y;
  const api = {};
  function useStage(k) {
    ST = STAGES[k] || S1;
    ({ BOXES, RAMPS, MOVERS, TILES, SWEEPERS, HAMMERS, PADS, CPS, METEORS, WATER, FALLS, FANS, SEG, BALLS, FINISH_Z, FINISH_Y } = ST);
    BALL_RAMP = BALLS ? RAMPS[BALLS.ramp] : null;
    BALL_LEN = BALL_RAMP ? (BALL_RAMP.z1 - BALL_RAMP.z0) + 4 : 0;
    Object.assign(api, { STAGE: ST, STAGE_ID: ST.id, BOXES, RAMPS, MOVERS, TILES, SWEEPERS, HAMMERS, PADS, CPS, METEORS, WATER, FALLS, FANS, SEG, BALLS, BALL_RAMP, FINISH_Z, FINISH_Y, ITEM_BOXES: ST.ITEM_BOXES, SPAWNS: ST.SPAWNS, LANES: ST.LANES });
    return ST;
  }

  // ---------- caminho ----------
  const _pa = {};
  // ponto do caminho mais perto de (x,z): avanço s, direção (fx,fz) e o ponto (cx,cz)
  function pathAt(x, z, o) {
    o = o || _pa;
    let bd = 1e18;
    for (let i = 0; i < SEG.length; i++) {
      const g = SEG[i];
      let t = (x - g.ax) * g.fx + (z - g.az) * g.fz; t = t < 0 ? 0 : t > g.L ? g.L : t;
      const px = g.ax + g.fx * t, pz = g.az + g.fz * t, d = (x - px) * (x - px) + (z - pz) * (z - pz);
      if (d < bd - 1e-6) { bd = d; o.s = g.s0 + t; o.fx = g.fx; o.fz = g.fz; o.cx = px; o.cz = pz; o.i = i; }
    }
    return o;
  }
  const pathS = (x, z) => pathAt(x, z).s;
  // ponto e direção do caminho no avanço s
  function pathPoint(s, o) {
    o = o || {};
    let g = SEG[SEG.length - 1];
    for (const q of SEG) if (s <= q.s0 + q.L) { g = q; break; }
    const t = Math.max(0, Math.min(g.L, s - g.s0));
    o.x = g.ax + g.fx * t; o.z = g.az + g.fz * t; o.fx = g.fx; o.fz = g.fz;
    return o;
  }
  // direção suave do caminho (mistura um pouco à frente para fazer a curva antes)
  function pathDir(s, ahead) {
    const a = pathPoint(s), b = pathPoint(s + (ahead || 4));
    let fx = a.fx + b.fx, fz = a.fz + b.fz; const l = Math.hypot(fx, fz);
    if (l < 1e-3) { fx = b.fx; fz = b.fz; } else { fx /= l; fz /= l; }
    return { fx, fz };
  }

  // ---------- coisas que se mexem ----------
  function moverPos(m, t) {
    let k = Math.sin(m.w * t + m.ph);
    if (m.pu) k = 0.5 - 0.5 * Math.cos(m.w * t + m.ph);
    return { dx: (m.ax || 0) * k, dy: (m.ay || 0) * k, dz: (m.az || 0) * k };
  }
  const moverOff = (m, t) => moverPos(m, t).dx;
  const tilePhase = (tl, t) => { const p = (t + tl.ph) % TILE_P; return p < 0 ? p + TILE_P : p; };
  const tileOn = (tl, t) => tilePhase(tl, t) < TILE_ON;
  const hammerAng = (h, t) => h.A * Math.sin(h.w * t + h.ph);
  const hammerHead = (h, t) => { const a = hammerAng(h, t); return { x: h.px + h.L * Math.sin(a), y: h.py - h.L * Math.cos(a), z: h.pz, a, av: h.A * h.w * Math.cos(h.w * t + h.ph) }; };
  function rampY(rp, z) { const k = (z - rp.z0) / (rp.z1 - rp.z0); return rp.ya + (rp.yb - rp.ya) * Math.max(0, Math.min(1, k)); }
  function rampH(rp, x, z) {
    const k = rp.ax === 'x' ? (x - rp.x0) / (rp.x1 - rp.x0) : (z - rp.z0) / (rp.z1 - rp.z0);
    return rp.ya + (rp.yb - rp.ya) * Math.max(0, Math.min(1, k));
  }
  const inRamp = (rp, x, z, m) => rp.ax === 'x' ? (x > rp.x0 && x < rp.x1 && z > rp.z0 - m && z < rp.z1 + m) : (x > rp.x0 - m && x < rp.x1 + m && z > rp.z0 && z < rp.z1);
  function ballsAt(t, out) {
    out = out || []; out.length = 0;
    if (!BALLS) return out;
    for (let li = 0; li < BALLS.lanes.length; li++) {
      const ln = BALLS.lanes[li];
      const n = Math.ceil(BALL_LEN / BALL_V / ln.P) + 1;
      let age0 = (t - ln.ph) % ln.P; if (age0 < 0) age0 += ln.P;
      for (let j = 0; j < n; j++) {
        const age = age0 + j * ln.P;
        const s = age * BALL_V;
        if (s > BALL_LEN || t - age < -4) continue;
        const z = BALL_RAMP.z1 - s;
        const y = (z >= BALL_RAMP.z0 ? rampY(BALL_RAMP, z) : BALLS.low) + BALL_R;
        out.push({ x: ln.x, y, z, s, li });
      }
    }
    return out;
  }
  // meteoros: cada um cai num lugar sorteado (sempre igual para todos) a cada P segundos
  const hash = (a, b) => { const x = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return x - Math.floor(x); };
  function meteorsAt(t, out) {
    out = out || []; out.length = 0;
    for (let f = 0; f < METEORS.length; f++) {
      const M = METEORS[f];
      for (let k = 0; k < M.n; k++) {
        const ph = k * M.P / M.n, c = Math.floor((t + ph) / M.P), p = (t + ph) - c * M.P;
        out.push({ x: M.x0 + hash(k + f * 31, c) * (M.x1 - M.x0), z: M.z0 + hash(c + 7, k * 3 + f) * (M.z1 - M.z0), y: M.y, p, P: M.P, id: f * 100 + k, c });
      }
    }
    return out;
  }
  // pedras que caem pela parede de escalar
  function fallAt(f, t) {
    let age = (t + f.ph) % f.P; if (age < 0) age += f.P;
    const y = f.y1 - age * FALL_V;
    return { x: f.x, z: f.z, y, on: y > f.y0 - 0.5, age };
  }
  const fanOn = (f, t) => { let p = (t + f.ph) % f.P; if (p < 0) p += f.P; return p < f.on; };
  function waterAt(x, z) {
    for (const w of WATER) if (x > w.x0 && x < w.x1 && z > w.z0 && z < w.z1) return w;
    return null;
  }

  // ---------- colisão ----------
  const inRect = (x, z, o, m) => x > o.x0 - m && x < o.x1 + m && z > o.z0 - m && z < o.z1 + m;

  // maior chão que dá para pisar em (x,z), até a altura ymax
  function groundAt(x, z, ymax, t, info) {
    let best = -1e9, bo = null, bk = 0, bm = null;
    const m = 0.12;
    for (const b of BOXES) if (b.y1 <= ymax && b.y1 > best && inRect(x, z, b, m)) { best = b.y1; bo = b; bk = 0; }
    for (const rp of RAMPS) if (inRamp(rp, x, z, m)) {
      const y = rampH(rp, x, z); if (y <= ymax && y > best) { best = y; bo = rp; bk = 1; }
    }
    for (const mv of MOVERS) {
      const o = moverPos(mv, t), top = mv.y1 + o.dy;
      if (top <= ymax && top > best && x > mv.x0 + o.dx - m && x < mv.x1 + o.dx + m && z > mv.z0 + o.dz - m && z < mv.z1 + o.dz + m) { best = top; bo = mv; bk = 2; bm = mv; }
    }
    for (const tl of TILES) if (tl.y1 <= ymax && tl.y1 > best && inRect(x, z, tl, m) && tileOn(tl, t)) { best = tl.y1; bo = tl; bk = 3; }
    if (info) { info.o = bo; info.k = bk; info.m = bm; }
    return best;
  }

  // empurra para fora das paredes (caixas, plataformas, pisos ligados)
  function pushWalls(s, t, h) {
    const test = (x0, x1, y0, y1, z0, z1) => {
      if (y1 <= s.y + STEP || y0 >= s.y + h) return;
      const cx = Math.max(x0, Math.min(s.x, x1)), cz = Math.max(z0, Math.min(s.z, z1));
      const dx = s.x - cx, dz = s.z - cz, d2 = dx * dx + dz * dz;
      if (d2 >= R * R) return;
      if (d2 > 1e-6) {
        const d = Math.sqrt(d2), p = R - d;
        s.x += dx / d * p; s.z += dz / d * p;
        const nx = dx / d, nz = dz / d, vn = s.vx * nx + s.vz * nz;
        if (vn < 0) { s.vx -= vn * nx; s.vz -= vn * nz; }
      } else {
        const l = s.x - x0, r = x1 - s.x, f = s.z - z0, b = z1 - s.z, mn = Math.min(l, r, f, b);
        if (mn === l) { s.x = x0 - R; s.vx = Math.min(0, s.vx); } else if (mn === r) { s.x = x1 + R; s.vx = Math.max(0, s.vx); }
        else if (mn === f) { s.z = z0 - R; s.vz = Math.min(0, s.vz); } else { s.z = z1 + R; s.vz = Math.max(0, s.vz); }
      }
    };
    for (const b of BOXES) test(b.x0, b.x1, b.y0, b.y1, b.z0, b.z1);
    for (const mv of MOVERS) { const o = moverPos(mv, t); test(mv.x0 + o.dx, mv.x1 + o.dx, mv.y0 + o.dy, mv.y1 + o.dy, mv.z0 + o.dz, mv.z1 + o.dz); }
    for (const tl of TILES) if (tileOn(tl, t)) test(tl.x0, tl.x1, tl.y0, tl.y1, tl.z0, tl.z1);
  }
  // encostado numa parede de escalar? devolve a normal (para fora da parede)
  function climbContact(s, h) {
    for (const b of BOXES) {
      if (!b.cl || s.y >= b.y1 - 0.15 || s.y + h <= b.y0) continue;
      const cx = Math.max(b.x0, Math.min(s.x, b.x1)), cz = Math.max(b.z0, Math.min(s.z, b.z1));
      const dx = s.x - cx, dz = s.z - cz, d = Math.hypot(dx, dz);
      if (d < R + 0.1 && d > 1e-4) return { nx: dx / d, nz: dz / d, top: b.y1 };
    }
    return null;
  }

  // obstáculos que derrubam. Devolve o empurrão {x,y,z} ou null
  const _balls = [], _mets = [];
  function hazards(s, t, h) {
    for (const sw of SWEEPERS) {
      const dzc = s.z - sw.cz, dxc = s.x - sw.cx;
      if (dxc * dxc + dzc * dzc > (sw.L + 1.5) * (sw.L + 1.5)) continue;
      const fy = s.y - sw.top;
      for (const [a0, hi] of sw.arms) {
        const band = hi ? HIGH : LOW;
        if (fy + h <= band[0] || fy >= band[1]) continue;
        const a = a0 + sw.w * t, ux = Math.cos(a), uz = Math.sin(a);
        const proj = Math.max(0, Math.min(sw.L, dxc * ux + dzc * uz));
        const px = dxc - ux * proj, pz = dzc - uz * proj, d = Math.hypot(px, pz);
        if (d < R + BAR_R) {
          const sg = Math.sign(sw.w), tx = -uz * sg, tz = ux * sg;
          const spd = Math.max(9, Math.abs(sw.w) * proj * 1.05);
          return { x: tx * spd, y: 7.5, z: tz * spd, k: 'bar' };
        }
      }
    }
    for (const hm of HAMMERS) {
      if (Math.abs(s.z - hm.pz) > 2.6 || Math.abs(s.x - hm.px) > 12) continue;
      const hd = hammerHead(hm, t);
      const cy = s.y + h / 2;
      const dx = s.x - hd.x, dy = cy - hd.y, dz = s.z - hd.z;
      if (Math.abs(dz) < 1.6 + R && dx * dx + dy * dy < (HAM_R + R + h * 0.3) * (HAM_R + R + h * 0.3)) {
        const dir = Math.sign(hd.av) || Math.sign(dx) || 1;
        return { x: dir * 17, y: 9, z: 0, k: 'ham' };
      }
    }
    // pistões empurram com força
    for (const mv of MOVERS) {
      if (!mv.kn) continue;
      const o = moverPos(mv, t), o2 = moverPos(mv, t + 0.05), vx = (o2.dx - o.dx) / 0.05, vz = (o2.dz - o.dz) / 0.05;
      if (Math.abs(vx) + Math.abs(vz) < 1.5) continue;
      const x0 = mv.x0 + o.dx - R - 0.08, x1 = mv.x1 + o.dx + R + 0.08, z0 = mv.z0 + o.dz - R - 0.08, z1 = mv.z1 + o.dz + R + 0.08;
      if (s.x > x0 && s.x < x1 && s.z > z0 && s.z < z1 && s.y < mv.y1 + o.dy && s.y + h > mv.y0 + o.dy) {
        if (Math.abs(vx) >= Math.abs(vz)) { if (Math.sign(vx) === Math.sign(s.x - (mv.x0 + mv.x1) / 2 - o.dx)) return { x: Math.sign(vx) * 15, y: 7, z: 0, k: 'push' }; }
        else if (Math.sign(vz) === Math.sign(s.z - (mv.z0 + mv.z1) / 2 - o.dz)) return { x: 0, y: 7, z: Math.sign(vz) * 15, k: 'push' };
      }
    }
    if (BALLS && s.z > BALL_RAMP.z0 - 6 && s.z < BALL_RAMP.z1 + 4 && s.x > BALL_RAMP.x0 - 4 && s.x < BALL_RAMP.x1 + 4) {
      ballsAt(t, _balls);
      for (const b of _balls) {
        const cy = s.y + h / 2, dx = s.x - b.x, dy = cy - b.y, dz = s.z - b.z;
        if (dx * dx + dy * dy + dz * dz < (BALL_R + R + 0.3) * (BALL_R + R + 0.3)) return { x: Math.sign(dx || 0.1) * 5, y: 8, z: -15, k: 'ball' };
      }
    }
    if (METEORS.length) {
      meteorsAt(t, _mets);
      for (const m of _mets) {
        if (m.p < m.P - 0.1) continue;
        const dx = s.x - m.x, dz = s.z - m.z, d = Math.hypot(dx, dz);
        if (d < MET_R && Math.abs(s.y - m.y) < 2.5) { const l = d || 1; return { x: dx / l * 13, y: 10, z: dz / l * 13, k: 'met' }; }
      }
    }
    for (const f of FALLS) {
      if (Math.abs(s.x - f.x) > 2 || Math.abs(s.z - f.z) > 2) continue;
      const p = fallAt(f, t); if (!p.on) continue;
      const cy = s.y + h / 2, dx = s.x - p.x, dy = cy - p.y, dz = s.z - p.z;
      if (dx * dx + dy * dy + dz * dz < (FALL_R + R + 0.25) * (FALL_R + R + 0.25)) return { x: f.nx * 7, y: 2, z: f.nz * 7, k: 'fall' };
    }
    return null;
  }

  function newState(x, z) {
    return { x, y: 0.02, z, vx: 0, vy: 0, vz: 0, yaw: 0, g: 1, cy: 0, jb: 0, pj: 0, pd: 0, dv: 0, dg: 0, kt: 0, st: 0, sl: 0, bo: 0, sh: 0, cp: 0, rs: 0, pt: 0, ic: 0, cv: 0, sw: 0, wj: 0, clb: 0, ps: z };
  }

  function respawnAt(s, rnd) {
    const c = CPS[s.cp], off = (rnd - 0.5) * 6;
    s.x = c.px + Math.cos(c.yaw) * off; s.y = c.y + 0.02; s.z = c.pz - Math.sin(c.yaw) * off;
    s.vx = s.vy = s.vz = 0; s.g = 1; s.dv = 0; s.dg = 0; s.kt = 0; s.st = 0; s.sl = 0; s.yaw = c.yaw; s.ic = 0; s.cv = 0; s.sw = 0; s.wj = 0; s.clb = 0;
    s.pt = 1.2;
    s.ps = pathS(s.x, s.z);
  }

  /**
   * Um passo de física.
   * i = { mx, mz (direção desejada no mundo, 0..1), j (pulo apertado), d (mergulho apertado), spd (multiplicador) }
   * Eventos: 1 pulo, 2 aterrissou, 4 derrubado, 8 mola, 16 seta, 32 mergulho, 64 caiu, 128 voltou, 256 caiu na água
   */
  function step(s, i, t, dt, rnd) {
    let ev = 0;
    if (s.rs > 0) {
      s.rs -= dt;
      if (s.rs <= 0) { respawnAt(s, rnd === undefined ? Math.random() : rnd); ev |= 128; }
      return ev;
    }
    for (const k of ['cy', 'jb', 'kt', 'st', 'sl', 'bo', 'sh', 'pt', 'wj', 'clb']) if (s[k] > 0) s[k] = Math.max(0, s[k] - dt);

    const h = s.dv ? HD : H;
    const jp = i.j && !s.pj, dp = i.d && !s.pd;
    s.pj = i.j ? 1 : 0; s.pd = i.d ? 1 : 0;
    if (jp) s.jb = 0.14;

    const swim = s.sw ? waterAt(s.x, s.z) : null;
    if (swim && s.dv) s.dv = 0;
    const ice = s.g && s.ic;
    const ctrl = s.st > 0 ? 0 : (s.kt > 0 ? 0.25 : (s.sl > 0 ? 0.3 : 1));
    let mx = i.mx || 0, mz = i.mz || 0;
    const ml = Math.hypot(mx, mz); if (ml > 1) { mx /= ml; mz /= ml; }
    const sp = RUN * (i.spd || 1) * (s.bo > 0 ? 1.55 : 1) * (s.sl > 0 ? 0.55 : 1) * (swim ? SWIM_K : 1);
    if (!s.dv) {
      const tx = mx * sp, tz = mz * sp;
      const acc = (swim ? SWIM_ACC : s.g ? (ml > 0.05 ? (ice ? ACC_ICE : ACC_G) : (ice ? DEC_ICE : DEC_G)) : ACC_A) * ctrl;
      const dvx = tx - s.vx, dvz = tz - s.vz, dl = Math.hypot(dvx, dvz), mxd = acc * dt;
      if (s.st > 0 && s.g) { const f = ice ? 1 : 8; s.vx *= Math.max(0, 1 - f * dt); s.vz *= Math.max(0, 1 - f * dt); }
      else if (dl > mxd) { s.vx += dvx / dl * mxd; s.vz += dvz / dl * mxd; } else if (ctrl > 0) { s.vx = tx; s.vz = tz; }
      if (ml > 0.1 && ctrl > 0) {
        const ty = Math.atan2(mx, mz);
        let d = ty - s.yaw; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI;
        s.yaw += d * Math.min(1, 14 * dt);
      }
      if (s.sl > 0) s.yaw += 11 * dt;
      if (swim) {
        // pulo para fora da água (perto da superfície)
        if (s.jb > 0 && ctrl > 0.2 && s.y > swim.y - SWIM_DEPTH - 0.5) { s.vy = SWIM_JUMP; s.sw = 0; s.wj = 0.45; s.jb = 0; s.jh = 1; ev |= 1; }
      } else if (s.jb > 0 && (s.g || s.cy > 0) && ctrl > 0.2) {
        s.vy = JUMP_V; s.g = 0; s.cy = 0; s.jb = 0; s.jh = 1; ev |= 1;
      }
      if (dp && ctrl > 0.2 && !swim && !s.clb) {
        const fx = ml > 0.1 ? mx : Math.sin(s.yaw), fz = ml > 0.1 ? mz : Math.cos(s.yaw), fl = Math.hypot(fx, fz) || 1;
        s.vx = fx / fl * DIVE_V * (s.bo > 0 ? 1.2 : 1); s.vz = fz / fl * DIVE_V * (s.bo > 0 ? 1.2 : 1);
        s.vy = s.g ? 5.5 : Math.max(s.vy, 3); s.g = 0; s.dv = 1; s.dg = 0; ev |= 32;
        s.yaw = Math.atan2(fx, fz);
      }
    } else if (s.g) {
      const f = ice ? 1 : 5;
      s.vx *= Math.max(0, 1 - f * dt); s.vz *= Math.max(0, 1 - f * dt);
      s.dg += dt;
      if (s.dg > 0.42) { s.dv = 0; s.dg = 0; }
    }

    const swimNow = s.sw && swim;
    if (swimNow) {
      // boia: fica com a cabeça fora da água
      const ty = swim.y - SWIM_DEPTH;
      s.vy += ((ty - s.y) * 30 - s.vy * 6) * dt;
    } else {
      if (s.vy <= 0) s.jh = 0;
      const gm = (s.jh && s.vy > 0 && !i.j && !s.dv && s.kt <= 0) ? 1.9 : 1;
      s.vy -= GRAV * gm * dt;
      if (s.vy < -40) s.vy = -40;
    }

    const info = {};
    const wasG = s.g;
    // carregado pela plataforma, esteira, correnteza ou vento
    if (s.g) {
      groundAt(s.x, s.z, s.y + 0.05, t, info);
      if (info.k === 2) { const a = moverPos(info.m, t), b = moverPos(info.m, t - dt); s.x += a.dx - b.dx; s.z += a.dz - b.dz; }
      if (s.cv) s.z += s.cv * dt;
    }
    if (swimNow) { s.x += swim.cx * dt; s.z += swim.cz * dt; }
    for (const f of FANS) if (s.x > f.x0 && s.x < f.x1 && s.z > f.z0 && s.z < f.z1 && s.y > f.y0 && s.y < f.y1 && fanOn(f, t)) { s.x += f.fx * dt; s.z += f.fz * dt; }

    s.x += s.vx * dt; s.z += s.vz * dt;
    pushWalls(s, t, h);

    // escalar: encostado na parede e empurrando contra ela
    if (ctrl > 0.2 && !s.dv && ml > 0.1) {
      const c = climbContact(s, h);
      if (c && (mx * -c.nx + mz * -c.nz) > 0.35 * ml) { s.vy = Math.max(s.vy, CLIMB_V); s.g = 0; s.clb = 0.15; s.jh = 0; }
    }

    const yPrev = s.y;
    s.y += s.vy * dt;
    const gy = groundAt(s.x, s.z, Math.max(yPrev, s.y) + STEP, t, info);
    s.ic = 0; s.cv = 0;
    if (swimNow) {
      // só pisa se o chão estiver perto da superfície (rampa, margem); o fundo da piscina não segura
      if (gy > swim.y - SWIM_DEPTH - 0.25 && gy > s.y - 0.08) { s.y = gy; s.vy = 0; s.g = 1; s.cy = 0.1; }
      else { if (s.y < gy) { s.y = gy; if (s.vy < 0) s.vy = 0; } s.g = 0; }
    } else if (s.vy <= 0 && (s.y <= gy || (wasG && s.y - gy < 0.4 && gy > -1e8))) {
      s.y = gy; s.vy = 0;
      if (!s.g) ev |= 2;
      s.g = 1; s.cy = 0.1;
      if (s.kt > 0.15) s.kt = 0.15;
      for (const p of PADS) if (Math.abs(p.y - gy) < 0.1 && s.x > p.x0 && s.x < p.x1 && s.z > p.z0 && s.z < p.z1) {
        if (p.k === 'speed') { if (s.bo < 0.9) ev |= 16; s.bo = Math.max(s.bo, 1.1); }
        else if (p.k === 'bounce') { s.vy = BOUNCE_V; s.vz = Math.max(s.vz, 7); s.g = 0; s.dv = 0; ev |= 8; }
        else if (p.k === 'ice') s.ic = 1;
        else if (p.k === 'conv') s.cv = p.c;
      }
    } else {
      if (s.g) s.cy = 0.1;
      s.g = 0;
    }
    if (s.vy > 0) {
      for (const b of BOXES) if (inRect(s.x, s.z, b, -0.05) && b.y0 > yPrev + h - 0.05 && b.y0 < s.y + h) { s.y = b.y0 - h; s.vy = 0; }
    }
    // entrou ou saiu da água
    const w = s.wj > 0 ? null : waterAt(s.x, s.z);
    if (w && s.y < w.y - 0.5 && s.y > w.y - 9 && !(s.g && s.y > w.y - 1.35)) {
      if (!s.sw) { ev |= 256; s.dv = 0; s.vx *= 0.5; s.vz *= 0.5; }
      s.sw = 1; s.g = 0;
    } else s.sw = 0;

    if (s.pt <= 0 && s.kt <= 0.2) {
      const k = hazards(s, t, h);
      if (k) {
        if (s.sh > 0) { s.vx = k.x * 0.25; s.vz = k.z * 0.25; }
        else { s.vx = k.x; s.vy = k.y; s.vz = k.z; s.g = 0; s.kt = 0.7; s.dv = 0; s.sw = 0; s.wj = 0.25; ev |= 4; }
      }
    }

    s.ps = pathS(s.x, s.z);
    for (let c = s.cp + 1; c < CPS.length; c++) if (s.ps > CPS[c].s && s.g && s.y > CPS[c].y - 0.6) s.cp = c;

    if (s.y < CPS[s.cp].y - 14 || s.y < -20) { s.rs = 1.1; ev |= 64; }
    return ev;
  }

  function knock(s, x, y, z) {
    if (s.sh > 0 || s.rs > 0) return false;
    s.vx = x; s.vy = y; s.vz = z; s.g = 0; s.kt = 0.7; s.dv = 0; s.sw = 0; s.wj = 0.25;
    return true;
  }

  function pushPeer(s, o) {
    const dx = s.x - o.x, dz = s.z - o.z, d2 = dx * dx + dz * dz;
    if (d2 > 0.81 || d2 < 1e-6 || Math.abs(s.y - o.y) > 1.2) return;
    const d = Math.sqrt(d2), p = (0.9 - d) * 0.5;
    s.x += dx / d * p; s.z += dz / d * p;
  }

  const progS = (s) => (s.ps !== undefined && s.x === undefined) ? s.ps : pathS(s.x || 0, s.z);
  const progress = (s) => Math.max(0, Math.min(1, (progS(s) + 6) / (FINISH_Z + 6)));
  const finished = (s) => pathS(s.x, s.z) > FINISH_Z && s.y > FINISH_Y - 3;
  // flags do boneco para desenhar (as mesmas no navegador e no servidor)
  const flagsOf = (s) => (s.g ? 1 : 0) | (s.dv ? 2 : 0) | (s.st > 0 ? 4 : 0) | (s.sl > 0 ? 8 : 0) | (s.bo > 0 ? 16 : 0) | (s.sh > 0 ? 32 : 0) | (s.rs > 0 ? 64 : 0) | (s.kt > 0 ? 128 : 0) | (s.sw ? 256 : 0) | (s.clb > 0 ? 512 : 0);

  Object.assign(api, {
    R, H, HD, RUN, GRAV, JUMP_V, MOLA_V, ITEMS, ITEM_NAMES, STEP, TILE_P, TILE_ON, TILE_WARN, LOW, HIGH, BAR_R, HAM_R, BALL_R, BALL_V, MET_R, FALL_R, SWIM_DEPTH,
    STAGES, useStage, moverPos, moverOff, tilePhase, tileOn, hammerAng, hammerHead, ballsAt, meteorsAt, fallAt, fanOn, waterAt, rampY, rampH, groundAt,
    pathAt, pathS, pathPoint, pathDir, climbContact,
    newState, respawnAt, step, knock, pushPeer, progress, finished, flagsOf, hazards
  });
  useStage(0);
  return api;
});
