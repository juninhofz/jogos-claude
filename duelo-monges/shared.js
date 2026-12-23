// DUELO DOS MONGES — código compartilhado entre servidor e navegador (mapa, movimento, mira, magias)
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DM = factory();
})(this, function () {
  const DT = 1 / 30;
  const R = 0.42, H = 1.8, G = 20, JUMP = 8.0, SPEED = 7.0, STEP = 0.62;
  const DASH_V = 24, DASH_T = 0.2;
  const ARENA_R = 42; // o templo flutua (agora todo mundo voa, então não tem mais queda)
  // voo o tempo todo: cada monge anda montado no próprio elemento
  const FLY_T = 6, FLY_CD = 16, FLY_SPEED = 13, FLY_MAX = 26;
  const MIN_Y = 0.5, HOV = 0.45, BOUND_R = 60;
  const PAD_R = 1.4, PAD_VY = 19.5;
  // carregar o ataque: segurar o botão deixa a magia maior e mais forte
  const CH_MIN = 0.22, CH_MAX = 1.1;
  const chargeK = (t) => (t < CH_MIN ? 0 : Math.min(1, (t - CH_MIN) / (CH_MAX - CH_MIN)));
  // paredes e coisas que aparecem durante a partida (parede de pedra)
  const DYN = [];
  const CAM_D = 4.3, CAM_R = 0.8, CAM_UP = 0.45, HEAD = 1.6;

  // caixas: [x0,y0,z0,x1,y1,z1,tipo]  tipo: p=plataforma, d=degrau, c=coluna/bloco, m=muro baixo
  const BOXES = [];
  const B = (x0, z0, x1, z1, h, k, y0 = 0) => BOXES.push([Math.min(x0, x1), y0, Math.min(z0, z1), Math.max(x0, x1), y0 + h, Math.max(z0, z1), k]);
  // M4 = coloca a peça girada nos 4 lados (o mapa fica justo para todo mundo)
  const M4 = (x0, z0, x1, z1, h, k, y0) => {
    let a = [x0, z0, x1, z1];
    for (let r = 0; r < 4; r++) { B(a[0], a[1], a[2], a[3], h, k, y0); a = [-a[1], a[0], -a[3], a[2]]; }
  };
  // centro: degrau, plataforma do pagode e 4 colunas
  B(-6, -6, 6, 6, 0.6, 'd');
  B(-4.6, -4.6, 4.6, 4.6, 1.2, 'p');
  M4(3.2, 3.2, 4.0, 4.0, 4.2, 'c', 1.2);
  // colunas do pátio
  M4(10.4, 3.9, 11.9, 5.4, 3.6, 'c');
  M4(3.9, 10.4, 5.4, 11.9, 3.6, 'c');
  // muros baixos na beira
  M4(35, -3, 36, 3, 1.3, 'm');
  // terraços nas diagonais (degraus até 1,8 m)
  M4(15.5, 15.5, 24.5, 24.5, 0.6, 'd');
  M4(16.2, 16.2, 23.8, 23.8, 1.2, 'd');
  M4(16.9, 16.9, 23.1, 23.1, 1.8, 'p');
  // pedras e colunas quebradas para se esconder
  M4(8, -15, 9.5, -13.5, 1.1, 'c');
  M4(30, -15.5, 31.4, -14.1, 1.2, 'c');
  M4(17, -27, 18.4, -25.6, 2.4, 'c');
  // ilhas no céu (só se chega voando ou pelo trampolim de vento)
  M4(24, -3, 30, 3, 0.6, 's', 7);
  B(-2.5, -2.5, 2.5, 2.5, 0.5, 's', 12);

  // trampolins de vento: jogam para a ilha do céu do mesmo lado
  const PADS = [];
  for (let k = 0; k < 4; k++) {
    const a = k * Math.PI / 2, c = Math.round(Math.cos(a)), sn = Math.round(Math.sin(a));
    PADS.push({ x: c * 20, z: sn * 20, tx: c * 27, tz: sn * 27 });
  }

  // arcos de vento: passar por dentro dá um turbo. Formam um circuito em volta do templo.
  const RINGS = [], RING_R = 2.6, RING_V = 30;
  for (let k = 0; k < 8; k++) {
    const a = k / 8 * Math.PI * 2 + Math.PI / 8, r = k % 2 ? 31 : 24;
    RINGS.push({ x: Math.cos(a) * r, y: k % 2 ? 11 : 6.5, z: Math.sin(a) * r, nx: -Math.sin(a), ny: 0, nz: Math.cos(a) });
  }
  const SPAWNS = [];
  for (let k = 0; k < 12; k++) { const a = (k + 0.5) * Math.PI / 6; SPAWNS.push([Math.cos(a) * 36, Math.sin(a) * 36]); }
  // runas: 0 = poder (ilha do céu no centro), 1-2 = vida, 3-4 = mana (terraços), 5-8 = voo (ilhas do céu)
  const RUNES = [
    { t: 'poder', x: 0, y: 12.5, z: 0 },
    { t: 'vida', x: 20, y: 1.8, z: 20 }, { t: 'vida', x: -20, y: 1.8, z: -20 },
    { t: 'mana', x: -20, y: 1.8, z: 20 }, { t: 'mana', x: 20, y: 1.8, z: -20 },
    { t: 'voo', x: 27, y: 7.6, z: 0 }, { t: 'voo', x: -27, y: 7.6, z: 0 },
    { t: 'voo', x: 0, y: 7.6, z: 27 }, { t: 'voo', x: 0, y: 7.6, z: -27 }
  ];
  // esferas de vida brilhando em cima das 8 colunas do pátio
  for (const [x, z] of [[11.15, 4.65], [-4.65, 11.15], [-11.15, -4.65], [4.65, -11.15], [4.65, 11.15], [-11.15, 4.65], [-4.65, -11.15], [11.15, -4.65]]) RUNES.push({ t: 'vida', x, y: 3.6, z, torre: 1 });

  const inArena = (x, z) => x * x + z * z <= ARENA_R * ARENA_R;
  function overlaps(x, y, z, h, b) { return x + R > b[0] && x - R < b[3] && y + h > b[1] && y < b[4] && z + R > b[2] && z - R < b[5]; }
  function anyOverlap(x, y, z, h) { for (const b of BOXES) if (overlaps(x, y, z, h, b)) return b; for (const b of DYN) if (overlaps(x, y, z, h, b)) return b; return null; }

  // s = {x,y,z,vx,vy,vz,g,dc(espera da esquiva),dt(tempo da esquiva),kt(tempo empurrado),fl(voo restante),fc(espera do voo),lp(lançado pelo trampolim)}
  // i = {f,s,j,d,v(voar),yaw,pitch}   o = {mul, dcd(espera da esquiva do elemento)}
  function step(s, i, o) {
    const mul = o && o.mul !== undefined ? o.mul : 1, dcd = (o && o.dcd) || 1.6;
    if (s.dc > 0) s.dc = Math.max(0, s.dc - DT);
    if (s.kt > 0) s.kt = Math.max(0, s.kt - DT);
    s.fl = 1; s.fc = 0;
    if (!s.bt) s.bt = 0; if (!s.rc) s.rc = 0;
    if (s.bt > 0) s.bt = Math.max(0, s.bt - DT);
    if (s.rc > 0) s.rc = Math.max(0, s.rc - DT);
    s.rg = 0;
    const sy = Math.sin(i.yaw), cy = Math.cos(i.yaw), pt = i.pitch || 0, sp = Math.sin(pt), cp = Math.cos(pt);
    const f = i.f || 0, st = i.s || 0, up = (i.j ? 1 : 0) - (i.c ? 1 : 0);
    // para onde quer ir: a frente segue a mira (olhar para baixo e ir para a frente = mergulhar)
    let mx = -sy * cp * f + cy * st, mz = -cy * cp * f - sy * st, my = sp * f * 0.9 + up;
    const ml = Math.hypot(mx, my, mz);
    if (ml > 1) { mx /= ml; my /= ml; mz /= ml; }
    // investida: um impulso rápido para onde estiver indo (ou para a frente)
    if (i.d && s.dc <= 0 && mul > 0 && !s.kt) {
      let dx = mx, dy = my, dz = mz; const l = Math.hypot(dx, dy, dz);
      if (l < 0.1) { dx = -sy; dy = 0; dz = -cy; } else { dx /= l; dy /= l; dz /= l; }
      s.vx = dx * DASH_V; s.vy = dy * DASH_V * 0.8; s.vz = dz * DASH_V; s.dt = DASH_T; s.dc = dcd;
    }
    if (s.dt > 0) {
      s.dt = Math.max(0, s.dt - DT);
    } else {
      // mergulho: descer dá velocidade; turbo dos arcos: bem mais rápido por um tempo
      const dive = my < 0 ? -my : 0;
      const v = FLY_SPEED * mul * (1 + dive * 0.45 - (my > 0 ? my * 0.08 : 0)) * (1 + s.bt * 0.9);
      const tx = mx * v, ty = my * v * (0.85 + dive * 0.3), tz = mz * v;
      // acelera rápido, mas freia devagar (desliza no ar)
      let k = ml > 0.05 ? 8 : 4.2;
      if (s.bt > 0) k = Math.min(k, 3);
      if (s.kt > 0) k = 1.3;
      k = Math.min(1, k * DT);
      s.vx += (tx - s.vx) * k; s.vy += (ty - s.vy) * k; s.vz += (tz - s.vz) * k;
    }
    // correntes de vento: empurram para cima
    let inPad = 0;
    for (const p of PADS) {
      if ((s.x - p.x) ** 2 + (s.z - p.z) ** 2 < PAD_R * PAD_R * 2.6 && s.y < 15) { s.vy = Math.min(s.vy + 42 * DT, 15); inPad = 1; break; }
    }
    s.lp = inPad;
    // arcos de vento
    if (s.rc <= 0) for (let n = 0; n < RINGS.length; n++) {
      const g = RINGS[n], rx = s.x - g.x, ry = s.y + 0.9 - g.y, rz = s.z - g.z;
      const al = rx * g.nx + ry * g.ny + rz * g.nz;
      if (Math.abs(al) > 1.1) continue;
      const px = rx - al * g.nx, py = ry - al * g.ny, pz = rz - al * g.nz;
      if (px * px + py * py + pz * pz > RING_R * RING_R) continue;
      const sg = s.vx * g.nx + s.vy * g.ny + s.vz * g.nz >= 0 ? 1 : -1;
      s.vx = g.nx * sg * RING_V; s.vy = g.ny * sg * RING_V + 1; s.vz = g.nz * sg * RING_V;
      s.bt = 1.1; s.rc = 0.7; s.rg = n + 1; s.dt = 0;
      break;
    }
    // limite do céu: empurra de volta com jeitinho
    const r = Math.hypot(s.x, s.z);
    if (r > BOUND_R) { const k = (r - BOUND_R) * 9 * DT; s.vx -= s.x / r * k; s.vz -= s.z / r * k; }
    if (s.y > FLY_MAX) s.vy = Math.min(s.vy, -(s.y - FLY_MAX) * 3);
    const h = H + HOV;
    // eixo X
    s.x += s.vx * DT;
    let b = anyOverlap(s.x, s.y - HOV, s.z, h);
    if (b) { s.x = s.vx > 0 ? b[0] - R - 1e-4 : b[3] + R + 1e-4; s.vx = 0; }
    // eixo Z
    s.z += s.vz * DT;
    b = anyOverlap(s.x, s.y - HOV, s.z, h);
    if (b) { s.z = s.vz > 0 ? b[2] - R - 1e-4 : b[5] + R + 1e-4; s.vz = 0; }
    // eixo Y
    s.y += s.vy * DT;
    s.g = 0;
    b = anyOverlap(s.x, s.y - HOV, s.z, h);
    if (b) {
      if (s.vy <= 0) { s.y = b[4] + HOV + 1e-4; s.vy = 0; s.g = 1; }
      else { s.y = b[1] - H - 1e-4; s.vy = 0; }
    }
    if (s.y < MIN_Y) { s.y = MIN_Y; if (s.vy < 0) s.vy = 0; s.g = 1; }
    const r2 = Math.hypot(s.x, s.z);
    if (r2 > BOUND_R + 4) { s.x *= (BOUND_R + 4) / r2; s.z *= (BOUND_R + 4) / r2; }
    return s;
  }

  // parede de pedra: 5 blocos lado a lado, virada para onde o monge olhava (mask = quais blocos existem)
  const WALL_N = 5, WALL_GAP = 1.25, WALL_HALF = 0.68, WALL_H = 4.4;
  function wallBoxes(cx, y0, cz, yaw, mask, h) {
    h = h || WALL_H;
    const rx = Math.cos(yaw), rz = -Math.sin(yaw), out = [];
    for (let k = 0; k < WALL_N; k++) {
      if (mask !== undefined && !(mask & (1 << k))) continue;
      const o = (k - (WALL_N - 1) / 2) * WALL_GAP, x = cx + rx * o, z = cz + rz * o;
      out.push([x - WALL_HALF, y0, z - WALL_HALF, x + WALL_HALF, y0 + h, z + WALL_HALF, 'w']);
    }
    return out;
  }

  // raio x caixa. Retorna distância ou -1
  function rayBox(ox, oy, oz, dx, dy, dz, b, maxT) {
    let t0 = 0, t1 = maxT;
    const o = [ox, oy, oz], d = [dx, dy, dz];
    for (let a = 0; a < 3; a++) {
      const lo = b[a], hi = b[a + 3];
      if (Math.abs(d[a]) < 1e-9) { if (o[a] < lo || o[a] > hi) return -1; continue; }
      let ta = (lo - o[a]) / d[a], tb = (hi - o[a]) / d[a];
      if (ta > tb) { const t = ta; ta = tb; tb = t; }
      if (ta > t0) t0 = ta;
      if (tb < t1) t1 = tb;
      if (t0 > t1) return -1;
    }
    return t0;
  }
  function rayWorld(ox, oy, oz, dx, dy, dz, maxT) {
    let best = maxT;
    if (dy < 0 && oy >= 0) { const tf = -oy / dy; if (tf < best && inArena(ox + dx * tf, oz + dz * tf)) best = tf; }
    for (const b of BOXES) {
      const t = rayBox(ox, oy, oz, dx, dy, dz, b, best);
      if (t >= 0 && t < best) best = t;
    }
    for (const b of DYN) {
      const t = rayBox(ox, oy, oz, dx, dy, dz, b, best);
      if (t >= 0 && t < best) best = t;
    }
    return best;
  }
  function dirFrom(yaw, pitch) {
    const cp = Math.cos(pitch);
    return [-Math.sin(yaw) * cp, Math.sin(pitch), -Math.cos(yaw) * cp];
  }
  // câmera em terceira pessoa (atrás e um pouco à direita do monge)
  function camOf(s, yaw, pitch) {
    const d = dirFrom(yaw, pitch), rx = Math.cos(yaw), rz = -Math.sin(yaw);
    return { x: s.x - d[0] * CAM_D + rx * CAM_R, y: s.y + HEAD + CAM_UP - d[1] * CAM_D, z: s.z - d[2] * CAM_D + rz * CAM_R, d };
  }
  // ponta do cajado (de onde saem as magias)
  function tipOf(s, yaw) {
    const rx = Math.cos(yaw), rz = -Math.sin(yaw), fx = -Math.sin(yaw), fz = -Math.cos(yaw);
    return [s.x + rx * 0.46 + fx * 0.35, s.y + 1.85, s.z + rz * 0.46 + fz * 0.35];
  }
  // para onde a magia vai: o ponto que a mira (centro da tela) encosta
  function aim(s, yaw, pitch) {
    const c = camOf(s, yaw, pitch), d = c.d;
    const sx = c.x + d[0] * CAM_D, sy = c.y + d[1] * CAM_D, sz = c.z + d[2] * CAM_D;
    const t = rayWorld(sx, sy, sz, d[0], d[1], d[2], 90);
    const T = [sx + d[0] * t, sy + d[1] * t, sz + d[2] * t];
    const o = tipOf(s, yaw);
    let dx = T[0] - o[0], dy = T[1] - o[1], dz = T[2] - o[2];
    const l = Math.hypot(dx, dy, dz);
    if (l < 1.5) { dx = d[0]; dy = d[1]; dz = d[2]; } else { dx /= l; dy /= l; dz /= l; }
    return { o, d: [dx, dy, dz], t: T };
  }

  // elementos: básico (clique) e especial (Q)
  const ELEMENTS = {
    fogo: {
      name: 'Fogo', color: 0xff7a2a, css: '#FF6A2A', robe: 0xd9442b, robeDark: 0xa8321d, hp: 140, dash: 1.6,
      basic: { name: 'Bola de fogo', kind: 'proj', spd: 27, dmg: 13, rate: 0.42, r: 0.38, life: 1.7, grav: 0, splash: 1.8 },
      spec: { name: 'Meteoro', mana: 40, cd: 5, desc: 'Cai do céu onde você mirar' },
      def: { name: 'Chuva de brasas', mana: 30, cd: 7, desc: 'Leque de 7 bolas de fogo de uma vez' },
      desc: 'Queima o inimigo aos poucos. Derrete quem estiver congelado.'
    },
    gelo: {
      name: 'Gelo', color: 0x8fdcff, css: '#3AB5F0', robe: 0x2f7fc9, robeDark: 0x1f5a94, hp: 140, dash: 1.6,
      basic: { name: 'Estilhaço', kind: 'proj', spd: 40, dmg: 11, rate: 0.34, r: 0.3, life: 1.3, grav: 0 },
      spec: { name: 'Nova gelada', mana: 45, cd: 6, desc: 'Congela todo mundo perto de você' },
      def: { name: 'Escudo de gelo', mana: 30, cd: 9, desc: 'Segura até 45 de dano e ninguém te empurra' },
      desc: 'Deixa lento. Três acertos seguidos congelam.'
    },
    raio: {
      name: 'Raio', color: 0xd9a6ff, css: '#9B5CF0', robe: 0x6b43c9, robeDark: 0x48298f, hp: 135, dash: 1.6,
      basic: { name: 'Faísca', kind: 'zap', range: 36, dmg: 9, rate: 0.3 },
      spec: { name: 'Corrente', mana: 40, cd: 5, desc: 'Pula de inimigo em inimigo e atordoa' },
      def: { name: 'Teleporte', mana: 25, cd: 5, desc: 'Some e aparece 10 metros à frente' },
      desc: 'Acerta na hora, sem viagem. Estilhaça quem estiver congelado.'
    },
    terra: {
      name: 'Terra', color: 0xc9a06a, css: '#8A6A3A', robe: 0x6f7f35, robeDark: 0x4d5a22, hp: 170, dash: 1.9,
      basic: { name: 'Pedrada', kind: 'proj', spd: 25, dmg: 21, rate: 0.72, r: 0.5, life: 1.8, grav: 7, knock: 6 },
      spec: { name: 'Erupção', mana: 40, cd: 6, desc: 'Espinhos de pedra saem do chão onde você mirar e jogam para o alto' },
      def: { name: 'Parede de pedra', mana: 30, cd: 8, desc: 'Levanta uma parede que segura magias e monges' },
      desc: 'Mais vida e golpes pesados que empurram. Esmaga quem estiver atordoado.'
    },
    vento: {
      name: 'Vento', color: 0xbff7ea, css: '#25B89A', robe: 0x2aa58c, robeDark: 0x1b7563, hp: 125, dash: 0.8,
      basic: { name: 'Lâmina de vento', kind: 'proj', spd: 46, dmg: 9, rate: 0.27, r: 0.42, life: 0.9, grav: 0, knock: 4, pierce: 1 },
      spec: { name: 'Tornado', mana: 40, cd: 6, desc: 'Redemoinho que levanta e arrasta' },
      def: { name: 'Rajada', mana: 25, cd: 6, desc: 'Sopro forte que empurra e desfaz magias' },
      desc: 'Investida rápida e empurrões fortes. Desfaz magias no ar. Espalha o fogo.'
    }
  };
  const EL_IDS = ['fogo', 'gelo', 'raio', 'terra', 'vento'];
  const PROJ_IDS = ['fogo', 'gelo', 'terra', 'vento', 'tornado', 'brasa'];
  const MANA_MAX = 100, MANA_REGEN = 11;

  return { DT, R, H, G, SPEED, JUMP, ARENA_R, FLY_T, FLY_CD, FLY_MAX, FLY_SPEED, MIN_Y, BOUND_R, DYN, RINGS, RING_R, wallBoxes, WALL_N, WALL_GAP, WALL_H, CH_MIN, CH_MAX, chargeK, DASH_V, PADS, PAD_R, CAM_D, HEAD, BOXES, SPAWNS, RUNES, inArena, step, rayBox, rayWorld, dirFrom, camOf, tipOf, aim, anyOverlap, ELEMENTS, EL_IDS, PROJ_IDS, MANA_MAX, MANA_REGEN };
});
