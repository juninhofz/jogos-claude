// DUELO DOS MONGES — código compartilhado entre servidor e navegador (mapa, movimento, mira, magias)
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DM = factory();
})(this, function () {
  const DT = 1 / 30;
  const R = 0.42, H = 1.8, G = 20, JUMP = 8.0, SPEED = 7.0, STEP = 0.62;
  const DASH_V = 20, DASH_T = 0.18;
  const ARENA_R = 42; // o templo flutua: fora desse círculo não tem chão
  // voo elemental: monta no próprio elemento por alguns segundos
  const FLY_T = 6, FLY_CD = 16, FLY_SPEED = 12.5, FLY_MAX = 18;
  const PAD_R = 1.4, PAD_VY = 19.5;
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

  const inArena = (x, z) => x * x + z * z <= ARENA_R * ARENA_R;
  function overlaps(x, y, z, h, b) { return x + R > b[0] && x - R < b[3] && y + h > b[1] && y < b[4] && z + R > b[2] && z - R < b[5]; }
  function anyOverlap(x, y, z, h) { for (const b of BOXES) if (overlaps(x, y, z, h, b)) return b; return null; }

  // s = {x,y,z,vx,vy,vz,g,dc(espera da esquiva),dt(tempo da esquiva),kt(tempo empurrado),fl(voo restante),fc(espera do voo),lp(lançado pelo trampolim)}
  // i = {f,s,j,d,v(voar),yaw,pitch}   o = {mul, dcd(espera da esquiva do elemento)}
  function step(s, i, o) {
    const mul = o && o.mul !== undefined ? o.mul : 1, dcd = (o && o.dcd) || 1.6;
    if (s.dc > 0) s.dc = Math.max(0, s.dc - DT);
    if (s.kt > 0) s.kt = Math.max(0, s.kt - DT);
    if (!s.fl) s.fl = 0; if (!s.fc) s.fc = 0; if (!s.lp) s.lp = 0;
    // voo: aperta para montar; apertando de novo desce antes
    if (i.v && mul > 0) {
      if (s.fl <= 0 && s.fc <= 0) { s.fl = FLY_T; s.lp = 0; s.vy = Math.max(s.vy, 4); s.g = 0; }
      else if (s.fl > 0 && s.fl < FLY_T - 0.4) { s.fl = 0; s.fc = FLY_CD; }
    }
    if (s.fl > 0) { s.fl = Math.max(0, s.fl - DT); if (s.fl <= 0) s.fc = FLY_CD; }
    else if (s.fc > 0) s.fc = Math.max(0, s.fc - DT);
    let fx = 0, fz = 0;
    const sy = Math.sin(i.yaw), cy = Math.cos(i.yaw);
    fx += -sy * (i.f || 0); fz += -cy * (i.f || 0);
    fx += cy * (i.s || 0); fz += -sy * (i.s || 0);
    const len = Math.hypot(fx, fz);
    if (len > 1) { fx /= len; fz /= len; }
    // esquiva: um impulso rápido para onde estiver andando (ou para a frente)
    if (i.d && s.dc <= 0 && mul > 0 && !s.kt) {
      let dx = fx, dz = fz; const l = Math.hypot(dx, dz);
      if (l < 0.1) { dx = -sy; dz = -cy; } else { dx /= l; dz /= l; }
      s.vx = dx * DASH_V; s.vz = dz * DASH_V; s.vy = Math.max(s.vy, 0.5); s.dt = DASH_T; s.dc = dcd;
    }
    if (s.dt > 0) {
      s.dt = Math.max(0, s.dt - DT);
    } else if (s.fl > 0) {
      // voando: vai para onde olha (inclusive para cima e para baixo), sem gravidade
      const d = dirFrom(i.yaw, i.pitch || 0), sp = FLY_SPEED * mul, f = i.f || 0, st = i.s || 0;
      let tx = d[0] * f * sp + cy * st * sp, tz = d[2] * f * sp - sy * st * sp, ty = d[1] * f * sp;
      if (i.j && mul > 0) ty += 6;
      if (s.y > FLY_MAX) ty = Math.min(ty, -2);
      let k = Math.min(1, 5 * DT);
      if (s.kt > 0) k = Math.min(1, 1.2 * DT);
      s.vx += (tx - s.vx) * k; s.vz += (tz - s.vz) * k; s.vy += (ty - s.vy) * k;
    } else {
      const tx = fx * SPEED * mul, tz = fz * SPEED * mul;
      let k = s.g ? Math.min(1, 14 * DT) : Math.min(1, 4 * DT);
      if (s.kt > 0) k = Math.min(1, 1.2 * DT);
      if (s.lp && !s.g) k = 0;
      s.vx += (tx - s.vx) * k; s.vz += (tz - s.vz) * k;
      if (s.g && i.j && mul > 0) { s.vy = JUMP; s.g = 0; }
      // trampolim de vento
      if (s.g && s.y < 0.2) for (const p of PADS) {
        if ((s.x - p.x) ** 2 + (s.z - p.z) ** 2 < PAD_R * PAD_R) {
          const dx = p.tx - s.x, dz = p.tz - s.z, l = Math.hypot(dx, dz) || 1;
          s.vy = PAD_VY; s.vx = dx / l * 5; s.vz = dz / l * 5; s.g = 0; s.lp = 1; break;
        }
      }
      s.vy -= G * DT;
      if (s.vy < -32) s.vy = -32;
    }
    const h = H;
    // eixo X
    s.x += s.vx * DT;
    let b = anyOverlap(s.x, s.y, s.z, h);
    if (b) {
      if (b[4] - s.y <= STEP && !anyOverlap(s.x, b[4] + 0.001, s.z, h) && (s.g || s.dt > 0)) s.y = b[4] + 0.001;
      else { s.x = s.vx > 0 ? b[0] - R - 1e-4 : b[3] + R + 1e-4; s.vx = 0; }
    }
    // eixo Z
    s.z += s.vz * DT;
    b = anyOverlap(s.x, s.y, s.z, h);
    if (b) {
      if (b[4] - s.y <= STEP && !anyOverlap(s.x, b[4] + 0.001, s.z, h) && (s.g || s.dt > 0)) s.y = b[4] + 0.001;
      else { s.z = s.vz > 0 ? b[2] - R - 1e-4 : b[5] + R + 1e-4; s.vz = 0; }
    }
    // eixo Y (chão só existe dentro do templo)
    const py = s.y;
    s.y += s.vy * DT;
    s.g = 0;
    if (s.y <= 0 && py >= -0.05 && s.vy <= 0 && inArena(s.x, s.z)) { s.y = 0; s.vy = 0; s.g = 1; }
    b = anyOverlap(s.x, s.y, s.z, h);
    if (b) {
      if (s.vy <= 0) { s.y = b[4]; s.vy = 0; s.g = 1; }
      else { s.y = b[1] - h - 1e-4; s.vy = 0; }
    }
    if (!s.g && s.vy <= 0) {
      if (Math.abs(s.y) <= 0.001 && inArena(s.x, s.z)) s.g = 1;
      else if (anyOverlap(s.x, s.y - 0.02, s.z, h)) s.g = 1;
    }
    if (s.g && s.lp) s.lp = 0;
    return s;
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
      name: 'Fogo', color: 0xff7a2a, css: '#FF6A2A', robe: 0xd9442b, robeDark: 0xa8321d, hp: 100, dash: 1.6,
      basic: { name: 'Bola de fogo', kind: 'proj', spd: 27, dmg: 13, rate: 0.42, r: 0.38, life: 1.7, grav: 0, splash: 1.8 },
      spec: { name: 'Meteoro', mana: 40, cd: 5, desc: 'Cai do céu onde você mirar' },
      desc: 'Queima o inimigo aos poucos. Derrete quem estiver congelado.'
    },
    gelo: {
      name: 'Gelo', color: 0x8fdcff, css: '#3AB5F0', robe: 0x2f7fc9, robeDark: 0x1f5a94, hp: 100, dash: 1.6,
      basic: { name: 'Estilhaço', kind: 'proj', spd: 40, dmg: 11, rate: 0.34, r: 0.3, life: 1.3, grav: 0 },
      spec: { name: 'Nova gelada', mana: 45, cd: 6, desc: 'Congela todo mundo perto de você' },
      desc: 'Deixa lento. Três acertos seguidos congelam.'
    },
    raio: {
      name: 'Raio', color: 0xd9a6ff, css: '#9B5CF0', robe: 0x6b43c9, robeDark: 0x48298f, hp: 100, dash: 1.6,
      basic: { name: 'Faísca', kind: 'zap', range: 36, dmg: 9, rate: 0.3 },
      spec: { name: 'Corrente', mana: 40, cd: 5, desc: 'Pula de inimigo em inimigo e atordoa' },
      desc: 'Acerta na hora, sem viagem. Estilhaça quem estiver congelado.'
    },
    terra: {
      name: 'Terra', color: 0xc9a06a, css: '#8A6A3A', robe: 0x6f7f35, robeDark: 0x4d5a22, hp: 125, dash: 1.9,
      basic: { name: 'Pedrada', kind: 'proj', spd: 25, dmg: 21, rate: 0.72, r: 0.5, life: 1.8, grav: 7, knock: 6 },
      spec: { name: 'Tremor', mana: 40, cd: 6, desc: 'Joga para o alto quem estiver perto' },
      desc: 'Mais vida e golpes pesados que empurram. Esmaga quem estiver atordoado.'
    },
    vento: {
      name: 'Vento', color: 0xbff7ea, css: '#25B89A', robe: 0x2aa58c, robeDark: 0x1b7563, hp: 90, dash: 0.8,
      basic: { name: 'Lâmina de vento', kind: 'proj', spd: 46, dmg: 9, rate: 0.27, r: 0.42, life: 0.9, grav: 0, knock: 4, pierce: 1 },
      spec: { name: 'Tornado', mana: 40, cd: 6, desc: 'Redemoinho que levanta e arrasta' },
      desc: 'Esquiva rápida e empurrões. Ótimo para jogar os outros para fora do templo. Espalha o fogo.'
    }
  };
  const EL_IDS = ['fogo', 'gelo', 'raio', 'terra', 'vento'];
  const PROJ_IDS = ['fogo', 'gelo', 'terra', 'vento', 'tornado'];
  const MANA_MAX = 100, MANA_REGEN = 11;

  return { DT, R, H, G, SPEED, JUMP, ARENA_R, FLY_T, FLY_CD, FLY_MAX, PADS, PAD_R, CAM_D, HEAD, BOXES, SPAWNS, RUNES, inArena, step, rayBox, rayWorld, dirFrom, camOf, tipOf, aim, anyOverlap, ELEMENTS, EL_IDS, PROJ_IDS, MANA_MAX, MANA_REGEN };
});
