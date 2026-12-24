/**
 * TOMBO TURBO — regras e física da pista, usadas igual no navegador e no servidor.
 * A pista corre no sentido +z. Tudo que se mexe (barras, martelos, bolas, plataformas,
 * piso que pisca) é calculado só a partir do relógio da corrida, então todo mundo vê igual.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TT = factory();
})(this, function () {
  'use strict';

  // ---------- constantes ----------
  const R = 0.45, H = 1.5, HD = 0.6;          // raio, altura em pé, altura no mergulho
  const RUN = 9.2, ACC_G = 60, ACC_A = 20, DEC_G = 38;
  const GRAV = 34, JUMP_V = 12.6, BOUNCE_V = 22, MOLA_V = 19;
  const DIVE_V = 13.5, STEP = 0.45;
  const FINISH_Z = 266;
  const ITEMS = ['turbo', 'mola', 'escudo', 'casca', 'bomba', 'raio'];
  const ITEM_NAMES = { turbo: 'Turbo', mola: 'Super pulo', escudo: 'Escudo', casca: 'Casca', bomba: 'Bomba', raio: 'Choque' };

  // ---------- pista ----------
  // caixas fixas: x0,x1,y0,y1,z0,z1, cor
  const BOXES = [];
  const box = (x0, x1, y0, y1, z0, z1, c) => BOXES.push({ x0, x1, y0, y1, z0, z1, c });
  box(-10, 10, -1.5, 0, -6, 18, 'a');          // largada
  box(-10, 10, 2.5, 4, 34, 44, 'b');           // patamar 1
  box(-12, 12, 2.5, 4, 44, 82, 'c');           // praça das barras
  box(-10, 10, 2.5, 4, 106, 114, 'b');         // checkpoint 2
  box(-2.5, 2.5, 3.2, 4, 114, 152, 'd');       // ponte dos martelos
  box(-10, 10, 2.5, 4, 178, 192, 'b');         // checkpoint 3 (molas)
  box(-10, 10, 4, 10, 192, 200, 'e');          // paredão / topo
  box(-12, 12, 16.5, 18, 244, 274, 'f');       // reta final
  // cerquinhas laterais na largada e na reta final (só decoração que também segura)
  box(-10.6, -10, 0, 0.8, -6, 18, 'w'); box(10, 10.6, 0, 0.8, -6, 18, 'w');
  box(-12.6, -12, 18, 18.8, 244, 274, 'w'); box(12, 12.6, 18, 18.8, 244, 274, 'w');
  box(-12, 12, 18, 19.2, 273.4, 274, 'w');

  // rampas: altura vai de ya (z0) até yb (z1)
  const RAMPS = [
    { x0: -8, x1: 8, z0: 18, z1: 34, ya: 0, yb: 4, c: 'r' },
    { x0: -7, x1: 7, z0: 200, z1: 244, ya: 10, yb: 18, c: 'r2' }
  ];

  // plataformas que vão e voltam em x
  const MOVERS = [
    { x0: -2.6, x1: 2.6, y0: 3.2, y1: 4, z0: 154, z1: 160, ax: 5, w: 1.15, ph: 0 },
    { x0: -2.6, x1: 2.6, y0: 3.2, y1: 4, z0: 162, z1: 168, ax: 5, w: 1.0, ph: 2.1 },
    { x0: -2.6, x1: 2.6, y0: 3.2, y1: 4, z0: 170, z1: 176, ax: 5, w: 1.45, ph: 4.0 }
  ];
  const moverOff = (m, t) => m.ax * Math.sin(m.w * t + m.ph);

  // piso que pisca (some e volta)
  const TILE_P = 4.4, TILE_ON = 3.0, TILE_WARN = 2.15;
  const TILES = [];
  for (let r = 0; r < 8; r++) for (let c = 0; c < 6; c++) {
    const i = TILES.length;
    const x0 = -9 + c * 3 + 0.2, z0 = 82 + r * 3 + 0.2;
    TILES.push({ x0, x1: x0 + 2.6, y0: 3.4, y1: 4, z0, z1: z0 + 2.6, ph: ((i * 7919 + r * 131) % 97) / 97 * TILE_P });
  }
  const tilePhase = (tl, t) => { const p = (t + tl.ph) % TILE_P; return p < 0 ? p + TILE_P : p; };
  const tileOn = (tl, t) => tilePhase(tl, t) < TILE_ON;

  // barras giratórias: braço baixo (pula) ou alto (mergulha por baixo)
  const LOW = [0.15, 0.95], HIGH = [1.05, 1.8];
  const SWEEPERS = [
    { cx: 0, cz: 53, top: 4, L: 11.6, w: 0.85, arms: [[0, 0], [Math.PI, 0]] },
    { cx: 0, cz: 72, top: 4, L: 11.6, w: -0.68, arms: [[0, 0], [Math.PI / 2, 1], [Math.PI, 0], [Math.PI * 1.5, 1]] },
    { cx: 0, cz: 256, top: 18, L: 11.6, w: 1.0, arms: [[0, 0], [Math.PI * 2 / 3, 0], [Math.PI * 4 / 3, 0]] }
  ];
  const BAR_R = 0.42;
  // pilar do meio de cada barra também é sólido
  for (const sw of SWEEPERS) box(sw.cx - 0.85, sw.cx + 0.85, sw.top, sw.top + 2.4, sw.cz - 0.85, sw.cz + 0.85, 'x');

  // martelos que balançam de um lado para o outro da ponte
  const HAMMERS = [
    { px: 0, py: 12, pz: 121, L: 7, A: 1.12, w: 2.0, ph: 0 },
    { px: 0, py: 12, pz: 129, L: 7, A: 1.12, w: 2.0, ph: 1.6 },
    { px: 0, py: 12, pz: 137, L: 7, A: 1.12, w: 2.2, ph: 3.3 },
    { px: 0, py: 12, pz: 145, L: 7, A: 1.12, w: 1.9, ph: 4.7 }
  ];
  const HAM_R = 1.15;
  const hammerAng = (h, t) => h.A * Math.sin(h.w * t + h.ph);
  const hammerHead = (h, t) => { const a = hammerAng(h, t); return { x: h.px + h.L * Math.sin(a), y: h.py - h.L * Math.cos(a), z: h.pz, a, av: h.A * h.w * Math.cos(h.w * t + h.ph) }; };

  // bolas gigantes que descem a última rampa
  const BALL_R = 1.3, BALL_V = 10.5;
  const BALL_RAMP = RAMPS[1];
  const BALL_LANES = [{ x: -4.4, P: 2.7, ph: 0.3 }, { x: 0, P: 3.2, ph: 1.4 }, { x: 4.4, P: 2.4, ph: 0.9 }];
  const BALL_LEN = (BALL_RAMP.z1 - BALL_RAMP.z0) + 4;
  function rampY(rp, z) { const k = (z - rp.z0) / (rp.z1 - rp.z0); return rp.ya + (rp.yb - rp.ya) * Math.max(0, Math.min(1, k)); }
  function ballsAt(t, out) {
    out = out || []; out.length = 0;
    for (let li = 0; li < BALL_LANES.length; li++) {
      const ln = BALL_LANES[li];
      const n = Math.ceil(BALL_LEN / BALL_V / ln.P) + 1;
      let age0 = (t - ln.ph) % ln.P; if (age0 < 0) age0 += ln.P;
      for (let j = 0; j < n; j++) {
        const age = age0 + j * ln.P;
        const s = age * BALL_V;
        if (s > BALL_LEN || t - age < -4) continue;
        const z = BALL_RAMP.z1 - s;
        const y = (z >= BALL_RAMP.z0 ? rampY(BALL_RAMP, z) : 10) + BALL_R;
        out.push({ x: ln.x, y, z, s, li, j: Math.floor((t - age) / ln.P) });
      }
    }
    return out;
  }

  // áreas especiais no chão
  const PADS = [
    { k: 'speed', x0: -7, x1: -3, z0: 10, z1: 15, y: 0 },
    { k: 'speed', x0: 3, x1: 7, z0: 10, z1: 15, y: 0 },
    { k: 'speed', x0: -2, x1: 2, z0: 38, z1: 42, y: 4 },
    { k: 'speed', x0: -1.6, x1: 1.6, z0: 116, z1: 119, y: 4 },
    { k: 'bounce', x0: -8, x1: -4, z0: 186.5, z1: 191, y: 4 },
    { k: 'bounce', x0: -2, x1: 2, z0: 186.5, z1: 191, y: 4 },
    { k: 'bounce', x0: 4, x1: 8, z0: 186.5, z1: 191, y: 4 },
    { k: 'speed', x0: -3, x1: 3, z0: 246, z1: 250, y: 18 }
  ];

  // caixas de poder
  const ITEM_BOXES = [];
  for (const z of [40]) for (const x of [-6.5, -2.2, 2.2, 6.5]) ITEM_BOXES.push({ x, y: 5.3, z });
  for (const x of [-6.5, -2.2, 2.2, 6.5]) ITEM_BOXES.push({ x, y: 5.3, z: 110 });
  for (const x of [-6.5, -2.2, 2.2, 6.5]) ITEM_BOXES.push({ x, y: 5.3, z: 183 });
  for (const x of [-4.4, 0, 4.4]) ITEM_BOXES.push({ x, y: 11.3, z: 196 });
  for (const x of [-8, 8]) ITEM_BOXES.push({ x, y: 1.3, z: 4 });

  // pontos de volta quando cai
  const CPS = [
    { z: -99, x: 0, y: 0, sz: 2 },
    { z: 44, x: 0, y: 4, sz: 46.5 },
    { z: 106, x: 0, y: 4, sz: 109 },
    { z: 178, x: 0, y: 4, sz: 181 },
    { z: 192, x: 0, y: 10, sz: 195.5 },
    { z: 244, x: 0, y: 18, sz: 246.5 }
  ];
  const SPAWNS = [];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) SPAWNS.push({ x: -6 + c * 4 + (r % 2) * 1.2, z: 5 - r * 2.6 });

  // ---------- colisão ----------
  const inRect = (x, z, o, m) => x > o.x0 - m && x < o.x1 + m && z > o.z0 - m && z < o.z1 + m;

  // maior chão que dá para pisar em (x,z), até a altura ymax
  function groundAt(x, z, ymax, t, info) {
    let best = -1e9, bo = null, bk = 0, bm = null;
    const m = 0.12;
    for (const b of BOXES) if (b.y1 <= ymax && b.y1 > best && inRect(x, z, b, m)) { best = b.y1; bo = b; bk = 0; }
    for (const rp of RAMPS) if (x > rp.x0 - m && x < rp.x1 + m && z > rp.z0 && z < rp.z1) {
      const y = rampY(rp, z); if (y <= ymax && y > best) { best = y; bo = rp; bk = 1; }
    }
    for (const mv of MOVERS) {
      const o = moverOff(mv, t);
      if (mv.y1 <= ymax && mv.y1 > best && x > mv.x0 + o - m && x < mv.x1 + o + m && z > mv.z0 - m && z < mv.z1 + m) { best = mv.y1; bo = mv; bk = 2; bm = mv; }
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
        // centro dentro da caixa: sai pelo lado mais perto
        const l = s.x - x0, r = x1 - s.x, f = s.z - z0, b = z1 - s.z, mn = Math.min(l, r, f, b);
        if (mn === l) { s.x = x0 - R; s.vx = Math.min(0, s.vx); } else if (mn === r) { s.x = x1 + R; s.vx = Math.max(0, s.vx); }
        else if (mn === f) { s.z = z0 - R; s.vz = Math.min(0, s.vz); } else { s.z = z1 + R; s.vz = Math.max(0, s.vz); }
      }
    };
    for (const b of BOXES) test(b.x0, b.x1, b.y0, b.y1, b.z0, b.z1);
    for (const mv of MOVERS) { const o = moverOff(mv, t); test(mv.x0 + o, mv.x1 + o, mv.y0, mv.y1, mv.z0, mv.z1); }
    for (const tl of TILES) if (tileOn(tl, t)) test(tl.x0, tl.x1, tl.y0, tl.y1, tl.z0, tl.z1);
  }

  // obstáculos que derrubam. Devolve o empurrão {x,y,z} ou null
  const _balls = [];
  function hazards(s, t, h) {
    // barras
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
          // direção em que a barra está varrendo naquele ponto
          const sg = Math.sign(sw.w), tx = -uz * sg, tz = ux * sg;
          const spd = Math.max(9, Math.abs(sw.w) * proj * 1.05);
          return { x: tx * spd, y: 7.5, z: tz * spd, k: 'bar' };
        }
      }
    }
    // martelos
    for (const hm of HAMMERS) {
      if (Math.abs(s.z - hm.pz) > 2.6) continue;
      const hd = hammerHead(hm, t);
      const cy = s.y + h / 2;
      const dx = s.x - hd.x, dy = cy - hd.y, dz = s.z - hd.z;
      // cabeça do martelo é um cilindro deitado no sentido z (largura 3.2)
      if (Math.abs(dz) < 1.6 + R && dx * dx + dy * dy < (HAM_R + R + h * 0.3) * (HAM_R + R + h * 0.3)) {
        const dir = Math.sign(hd.av) || Math.sign(dx) || 1;
        return { x: dir * 17, y: 9, z: (Math.random() - 0.5) * 3, k: 'ham' };
      }
    }
    // bolas
    if (s.z > 194 && s.z < 248) {
      ballsAt(t, _balls);
      for (const b of _balls) {
        const cy = s.y + h / 2, dx = s.x - b.x, dy = cy - b.y, dz = s.z - b.z;
        if (dx * dx + dy * dy + dz * dz < (BALL_R + R + 0.3) * (BALL_R + R + 0.3)) {
          return { x: Math.sign(dx || 0.1) * 5, y: 8, z: -15, k: 'ball' };
        }
      }
    }
    return null;
  }

  function newState(x, z) {
    return { x, y: 0.02, z, vx: 0, vy: 0, vz: 0, yaw: 0, g: 1, cy: 0, jb: 0, pj: 0, pd: 0, dv: 0, dg: 0, kt: 0, st: 0, sl: 0, bo: 0, sh: 0, cp: 0, rs: 0, pt: 0 };
  }

  function respawnAt(s, rnd) {
    const c = CPS[s.cp];
    s.x = c.x + (rnd - 0.5) * 6; s.y = c.y + 0.02; s.z = c.sz;
    s.vx = s.vy = s.vz = 0; s.g = 1; s.dv = 0; s.dg = 0; s.kt = 0; s.st = 0; s.sl = 0; s.yaw = 0;
    s.pt = 1.2; // proteção depois de voltar
  }

  /**
   * Um passo de física.
   * i = { mx, mz (direção desejada no mundo, 0..1), j (pulo apertado), d (mergulho apertado), spd (multiplicador) }
   * Devolve um número com marcas de eventos: 1 pulo, 2 aterrissou, 4 derrubado, 8 mola, 16 seta, 32 mergulho, 64 caiu, 128 voltou
   */
  function step(s, i, t, dt, rnd) {
    let ev = 0;
    if (s.rs > 0) {
      s.rs -= dt;
      if (s.rs <= 0) { respawnAt(s, rnd === undefined ? Math.random() : rnd); ev |= 128; }
      return ev;
    }
    for (const k of ['cy', 'jb', 'kt', 'st', 'sl', 'bo', 'sh', 'pt']) if (s[k] > 0) s[k] = Math.max(0, s[k] - dt);

    const h = s.dv ? HD : H;
    const jp = i.j && !s.pj, dp = i.d && !s.pd;
    s.pj = i.j ? 1 : 0; s.pd = i.d ? 1 : 0;
    if (jp) s.jb = 0.14;

    // controle
    const ctrl = s.st > 0 ? 0 : (s.kt > 0 ? 0.25 : (s.sl > 0 ? 0.3 : 1));
    let mx = i.mx || 0, mz = i.mz || 0;
    const ml = Math.hypot(mx, mz); if (ml > 1) { mx /= ml; mz /= ml; }
    const sp = RUN * (i.spd || 1) * (s.bo > 0 ? 1.55 : 1) * (s.sl > 0 ? 0.55 : 1);
    if (!s.dv) {
      const tx = mx * sp, tz = mz * sp;
      const acc = (s.g ? (ml > 0.05 ? ACC_G : DEC_G) : ACC_A) * ctrl;
      const dvx = tx - s.vx, dvz = tz - s.vz, dl = Math.hypot(dvx, dvz), mxd = acc * dt;
      if (s.st > 0 && s.g) { s.vx *= Math.max(0, 1 - 8 * dt); s.vz *= Math.max(0, 1 - 8 * dt); }
      else if (dl > mxd) { s.vx += dvx / dl * mxd; s.vz += dvz / dl * mxd; } else if (ctrl > 0) { s.vx = tx; s.vz = tz; }
      if (ml > 0.1 && ctrl > 0) {
        const ty = Math.atan2(mx, mz);
        let d = ty - s.yaw; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI;
        s.yaw += d * Math.min(1, 14 * dt);
      }
      if (s.sl > 0) s.yaw += 11 * dt;
      // pulo
      if (s.jb > 0 && (s.g || s.cy > 0) && ctrl > 0.2) {
        s.vy = JUMP_V; s.g = 0; s.cy = 0; s.jb = 0; s.jh = 1; ev |= 1;
      }
      // mergulho
      if (dp && ctrl > 0.2) {
        const fx = ml > 0.1 ? mx : Math.sin(s.yaw), fz = ml > 0.1 ? mz : Math.cos(s.yaw), fl = Math.hypot(fx, fz) || 1;
        s.vx = fx / fl * DIVE_V * (s.bo > 0 ? 1.2 : 1); s.vz = fz / fl * DIVE_V * (s.bo > 0 ? 1.2 : 1);
        s.vy = s.g ? 5.5 : Math.max(s.vy, 3); s.g = 0; s.dv = 1; s.dg = 0; ev |= 32;
        s.yaw = Math.atan2(fx, fz);
      }
    } else if (s.g) {
      // deslizando depois do mergulho
      s.vx *= Math.max(0, 1 - 5 * dt); s.vz *= Math.max(0, 1 - 5 * dt);
      s.dg += dt;
      if (s.dg > 0.42) { s.dv = 0; s.dg = 0; }
    }

    // gravidade (pula mais baixo se soltar o botão)
    if (s.vy <= 0) s.jh = 0;
    const gm = (s.jh && s.vy > 0 && !i.j && !s.dv && s.kt <= 0) ? 1.9 : 1;
    s.vy -= GRAV * gm * dt;
    if (s.vy < -40) s.vy = -40;

    const info = {};
    const wasG = s.g;
    // carregado pela plataforma
    if (s.g) {
      groundAt(s.x, s.z, s.y + 0.05, t, info);
      if (info.k === 2) s.x += moverOff(info.m, t) - moverOff(info.m, t - dt);
    }

    s.x += s.vx * dt; s.z += s.vz * dt;
    pushWalls(s, t, h);

    const yPrev = s.y;
    s.y += s.vy * dt;
    const gy = groundAt(s.x, s.z, Math.max(yPrev, s.y) + STEP, t, info);
    if (s.vy <= 0 && (s.y <= gy || (wasG && s.y - gy < 0.4 && gy > -1e8))) {
      s.y = gy; s.vy = 0;
      if (!s.g) ev |= 2;
      s.g = 1; s.cy = 0.1;
      if (s.kt > 0.15) s.kt = 0.15;
      // áreas especiais
      for (const p of PADS) if (Math.abs(p.y - gy) < 0.1 && s.x > p.x0 && s.x < p.x1 && s.z > p.z0 && s.z < p.z1) {
        if (p.k === 'speed') { if (s.bo < 0.9) ev |= 16; s.bo = Math.max(s.bo, 1.1); }
        else if (p.k === 'bounce') { s.vy = BOUNCE_V; s.vz = Math.max(s.vz, 7); s.g = 0; s.dv = 0; ev |= 8; }
      }
    } else {
      if (s.g) s.cy = 0.1;
      s.g = 0;
    }
    // bateu a cabeça embaixo de algo
    if (s.vy > 0) {
      for (const b of BOXES) if (inRect(s.x, s.z, b, -0.05) && b.y0 > yPrev + h - 0.05 && b.y0 < s.y + h) { s.y = b.y0 - h; s.vy = 0; }
    }

    // obstáculos
    if (s.pt <= 0 && s.kt <= 0.2) {
      const k = hazards(s, t, h);
      if (k) {
        if (s.sh > 0) { s.vx = k.x * 0.25; s.vz = k.z * 0.25; }
        else { s.vx = k.x; s.vy = k.y; s.vz = k.z; s.g = 0; s.kt = 0.7; s.dv = 0; ev |= 4; }
      }
    }

    // pontos de volta
    for (let c = s.cp + 1; c < CPS.length; c++) if (s.z > CPS[c].z && s.g && s.y > CPS[c].y - 0.6) s.cp = c;

    // caiu da pista
    if (s.y < CPS[s.cp].y - 14 || s.y < -20) { s.rs = 1.1; ev |= 64; }
    return ev;
  }

  // empurrão aplicado de fora (bomba etc.)
  function knock(s, x, y, z) {
    if (s.sh > 0 || s.rs > 0) return false;
    s.vx = x; s.vy = y; s.vz = z; s.g = 0; s.kt = 0.7; s.dv = 0;
    return true;
  }

  // dois bonecos se empurrando de leve
  function pushPeer(s, o) {
    const dx = s.x - o.x, dz = s.z - o.z, d2 = dx * dx + dz * dz;
    if (d2 > 0.81 || d2 < 1e-6 || Math.abs(s.y - o.y) > 1.2) return;
    const d = Math.sqrt(d2), p = (0.9 - d) * 0.5;
    s.x += dx / d * p; s.z += dz / d * p;
  }

  const progress = (s) => Math.max(0, Math.min(1, (s.z + 6) / (FINISH_Z + 6)));

  return {
    R, H, HD, RUN, GRAV, JUMP_V, MOLA_V, FINISH_Z, ITEMS, ITEM_NAMES, STEP,
    BOXES, RAMPS, MOVERS, TILES, TILE_P, TILE_ON, TILE_WARN, SWEEPERS, LOW, HIGH, BAR_R, HAMMERS, HAM_R,
    BALL_R, BALL_V, BALL_LANES, BALL_RAMP, PADS, ITEM_BOXES, CPS, SPAWNS,
    moverOff, tilePhase, tileOn, hammerAng, hammerHead, ballsAt, rampY, groundAt,
    newState, respawnAt, step, knock, pushPeer, progress, hazards
  };
});
