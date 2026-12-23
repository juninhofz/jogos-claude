// STRIKE ZONE — código compartilhado entre servidor e navegador (mapa, movimento, raios)
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SZ = factory();
})(this, function () {
  const DT = 1 / 30;
  const R = 0.38, H = 1.8, HC = 1.2, EYE = 1.62, EYEC = 1.05;
  const G = 20, JUMP = 6.4, SPEED = 5.4, STEP = 0.55;

  // caixas: [x0,y0,z0,x1,y1,z1,tipo]   tipo: w=parede, c=caixote, b=bloco, d=borda
  const BOXES = [];
  const B = (x0, z0, x1, z1, h = 4, k = 'w', y0 = 0) => BOXES.push([Math.min(x0, x1), y0, Math.min(z0, z1), Math.max(x0, x1), y0 + h, Math.max(z0, z1), k]);

  // M = coloca a peça e o espelho dela (lado norte e lado sul iguais)
  const M = (x0, z0, x1, z1, h, k, y0) => { B(x0, z0, x1, z1, h, k, y0); B(x0, -z0, x1, -z1, h, k, y0); };
  // tipos extras: p=plataforma/degrau, r=barril

  // bordas do mapa (64 x 44)
  B(-33, -23, 33, -22, 6, 'd'); B(-33, 22, 33, 23, 6, 'd');
  B(-33, -22, -32, 22, 6, 'd'); B(32, -22, 33, 22, 6, 'd');
  // divisórias das 3 rotas (norte, meio, sul), com arco na passagem
  M(-6, -11, 4, -8); M(7, -11, 18, -8); M(4, -11, 7, -8, 1.4, 'w', 2.6);
  // meio
  B(-2, -2, 2, 2, 1.1, 'c'); B(-1, -1, 1, 1, 1, 'c', 1.1);
  B(10, -4, 12, 4, 3, 'b');
  B(-10, -3, -8, 3, 2.2, 'b');
  M(5, -5.6, 5.7, -4.9, 1, 'r'); M(5.8, -5.6, 6.5, -4.9, 1, 'r');
  B(-4.4, -0.35, -3.7, 0.35, 1, 'r');
  // rotas norte e sul
  M(2, -19, 4, -17, 1.1, 'c'); M(12, -16, 14, -14, 1.1, 'c'); M(12, -16, 13, -15, 1, 'c', 1.1);
  M(-3, -16, -1, -14, 1.1, 'c');
  M(8, -21.6, 8.7, -20.9, 1, 'r'); M(8.8, -21.6, 9.5, -20.9, 1, 'r');
  M(19, -22, 21, -15, 4); M(19, -13, 21, -11, 4); M(19, -15, 21, -13, 1.4, 'w', 2.6);
  // proteções das bases
  M(22, -10, 23, -7, 3, 'b');
  M(-23, -10, -22, -7, 3, 'b');
  // locais A (norte) e B (sul): plataforma com degrau, caixotes e barril
  M(-25, -22, -20, -18, 1.0, 'p'); M(-20, -21, -19, -19, 0.5, 'p');
  M(-17, -20, -15, -18, 1.1, 'c'); M(-13, -14, -11, -12, 1.1, 'c'); M(-21, -13, -19, -11, 2.2, 'c');
  M(-9, -21, -7, -15, 3, 'b');
  M(-12.4, -21.6, -11.7, -20.9, 1, 'r');

  const SITES = [{ n: 'A', x: -15, z: -16, r: 5.5 }, { n: 'B', x: -15, z: 16, r: 5.5 }];
  const SPAWNS = [[], []]; // [0]=atacantes (leste) [1]=defensores (oeste)
  for (const x of [26, 28, 30]) for (const z of [-5, -2, 2, 5]) SPAWNS[0].push([x, z]);
  for (const x of [-26, -28, -30]) for (const z of [-5, -2, 2, 5]) SPAWNS[1].push([x, z]);
  const BOUNDS = { x0: -32, x1: 32, z0: -22, z1: 22 };

  function hOf(s) { return s.c ? HC : H; }
  function overlaps(x, y, z, h, b) {
    return x + R > b[0] && x - R < b[3] && y + h > b[1] && y < b[4] && z + R > b[2] && z - R < b[5];
  }
  function anyOverlap(x, y, z, h) {
    for (const b of BOXES) if (overlaps(x, y, z, h, b)) return b;
    return null;
  }

  // s = {x,y,z,vx,vy,vz,g(chão),c(agachado)}   i = {f,s,j,c,w,yaw}   mul = multiplicador de velocidade
  function step(s, i, mul) {
    mul = mul || 1;
    // agachar / levantar
    if (i.c) s.c = 1;
    else if (s.c && !anyOverlap(s.x, s.y, s.z, H)) s.c = 0;
    const h = hOf(s);
    let fx = 0, fz = 0;
    const sy = Math.sin(i.yaw), cy = Math.cos(i.yaw);
    fx += -sy * (i.f || 0); fz += -cy * (i.f || 0);
    fx += cy * (i.s || 0); fz += -sy * (i.s || 0);
    const len = Math.hypot(fx, fz);
    if (len > 1) { fx /= len; fz /= len; }
    let sp = SPEED * mul;
    if (s.c) sp *= 0.45; else if (i.w) sp *= 0.52;
    const tx = fx * sp, tz = fz * sp;
    const k = s.g ? Math.min(1, 14 * DT) : Math.min(1, 2.2 * DT);
    s.vx += (tx - s.vx) * k; s.vz += (tz - s.vz) * k;
    if (s.g && i.j && !s.c) { s.vy = JUMP; s.g = 0; }
    s.vy -= G * DT;
    if (s.vy < -30) s.vy = -30;

    // eixo X
    s.x += s.vx * DT;
    let b = anyOverlap(s.x, s.y, s.z, h);
    if (b) {
      if (s.g && b[4] - s.y <= STEP && !anyOverlap(s.x, b[4] + 0.001, s.z, h)) s.y = b[4] + 0.001;
      else { s.x = s.vx > 0 ? b[0] - R - 1e-4 : b[3] + R + 1e-4; s.vx = 0; }
    }
    // eixo Z
    s.z += s.vz * DT;
    b = anyOverlap(s.x, s.y, s.z, h);
    if (b) {
      if (s.g && b[4] - s.y <= STEP && !anyOverlap(s.x, b[4] + 0.001, s.z, h)) s.y = b[4] + 0.001;
      else { s.z = s.vz > 0 ? b[2] - R - 1e-4 : b[5] + R + 1e-4; s.vz = 0; }
    }
    // eixo Y
    s.y += s.vy * DT;
    s.g = 0;
    if (s.y <= 0) { s.y = 0; s.vy = 0; s.g = 1; }
    b = anyOverlap(s.x, s.y, s.z, h);
    if (b) {
      if (s.vy <= 0) { s.y = b[4]; s.vy = 0; s.g = 1; }
      else { s.y = b[1] - h - 1e-4; s.vy = 0; }
    }
    // verifica se está pisando em algo (para não "flutuar" na borda)
    if (!s.g && s.vy <= 0) {
      if (s.y <= 0.001) s.g = 1;
      else if (anyOverlap(s.x, s.y - 0.02, s.z, h)) s.g = 1;
    }
    return s;
  }

  // raio x caixa (slab). Retorna distância ou -1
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
    if (dy < 0) { const tf = -oy / dy; if (tf < best) best = tf; }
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

  // armas
  const WEAPONS = {
    pistol: { name: 'Pistola', slot: 2, price: 0, dmg: 30, rate: 0.17, mag: 12, res: 48, reload: 1.6, spread: 0.008, move: 0.03, auto: 0, pellets: 1, speed: 1, reward: 300, range: 60, head: 3.5 },
    smg: { name: 'Submetralhadora', slot: 1, price: 1200, dmg: 24, rate: 0.075, mag: 30, res: 120, reload: 2.0, spread: 0.022, move: 0.02, auto: 1, pellets: 1, speed: 1, reward: 600, range: 45, head: 3 },
    shotgun: { name: 'Escopeta', slot: 1, price: 1800, dmg: 16, rate: 0.85, mag: 7, res: 28, reload: 2.6, spread: 0.075, move: 0.02, auto: 0, pellets: 9, speed: 0.95, reward: 900, range: 22, head: 2 },
    rifle: { name: 'Fuzil', slot: 1, price: 2700, dmg: 34, rate: 0.1, mag: 30, res: 90, reload: 2.4, spread: 0.006, move: 0.08, auto: 1, pellets: 1, speed: 0.9, reward: 300, range: 90, head: 4 },
    sniper: { name: 'Sniper', slot: 1, price: 4750, dmg: 115, rate: 1.4, mag: 5, res: 20, reload: 3.2, spread: 0.09, move: 0.12, auto: 0, pellets: 1, speed: 0.85, reward: 100, range: 150, head: 2, scope: 1 },
    knife: { name: 'Faca', slot: 3, price: 0, dmg: 45, rate: 0.5, mag: 0, res: 0, reload: 0, spread: 0, move: 0, auto: 1, pellets: 1, speed: 1.08, reward: 1500, range: 2.2, head: 1.5, melee: 1 },
    he: { name: 'Granada', slot: 4, price: 300, nade: 1, fuse: 1.6, dmg: 100, radius: 8.5, rate: 0.6, mag: 0, res: 0, reload: 0, spread: 0, move: 0, auto: 0, pellets: 1, speed: 1, reward: 300, range: 0, head: 1 },
    flash: { name: 'Granada de luz', slot: 4, price: 200, nade: 1, fuse: 1.4, dmg: 0, rate: 0.6, mag: 0, res: 0, reload: 0, spread: 0, move: 0, auto: 0, pellets: 1, speed: 1, reward: 0, range: 0, head: 1 },
    smoke: { name: 'Fumaça', slot: 4, price: 300, nade: 1, fuse: 1.8, dmg: 0, rate: 0.6, mag: 0, res: 0, reload: 0, spread: 0, move: 0, auto: 0, pellets: 1, speed: 1, reward: 0, range: 0, head: 1 }
  };
  const ARMOR_PRICE = 650;
  const NADES = ['he', 'flash', 'smoke'];
  const SMOKE_R = 3.2, SMOKE_T = 15;
  const WEAPON_IDS = ['pistol', 'smg', 'shotgun', 'rifle', 'sniper', 'knife', 'he', 'flash', 'smoke'];

  return { DT, R, H, HC, EYE, EYEC, G, SPEED, BOXES, SITES, SPAWNS, BOUNDS, step, rayBox, rayWorld, dirFrom, anyOverlap, hOf, WEAPONS, WEAPON_IDS, ARMOR_PRICE, NADES, SMOKE_R, SMOKE_T };
});
