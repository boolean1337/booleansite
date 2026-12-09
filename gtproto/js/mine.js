// Процедурная шахта: скалярное поле (f > 0 - воздух), сетка + surface nets для меша,
// столкновения по градиенту поля. Всё детерминировано от seed.

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

function rng(seed) {
  let s = seed | 0;
  return () => { s = (s * 1664525 + 1013904223) | 0; return (s >>> 0) / 4294967296; };
}

function hash3(ix, iy, iz, seed) {
  let h = (ix * 374761393 + iy * 668265263 + iz * 2147483647 + seed * 144665) | 0;
  h = (h ^ (h >>> 13)) * 1274126177 | 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function vnoise(x, y, z, seed) {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const fx = x - ix, fy = y - iy, fz = z - iz;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy), w = fz * fz * (3 - 2 * fz);
  const l = (a, b, t) => a + (b - a) * t;
  return l(
    l(l(hash3(ix, iy, iz, seed), hash3(ix + 1, iy, iz, seed), u), l(hash3(ix, iy + 1, iz, seed), hash3(ix + 1, iy + 1, iz, seed), u), v),
    l(l(hash3(ix, iy, iz + 1, seed), hash3(ix + 1, iy, iz + 1, seed), u), l(hash3(ix, iy + 1, iz + 1, seed), hash3(ix + 1, iy + 1, iz + 1, seed), u), v),
    w) * 2 - 1;
}

const ZONES = [
  { id: 'entry', ore: null, color: [0.34, 0.31, 0.29] },
  { id: 'gold', ore: 'gold', color: [0.40, 0.33, 0.22] },
  { id: 'sapphire', ore: 'sapphire', color: [0.29, 0.27, 0.40] },
  { id: 'diamond', ore: 'diamond', color: [0.25, 0.36, 0.40] },
  { id: 'emerald', ore: 'emerald', color: [0.24, 0.38, 0.30] },
];

// Настраиваемые параметры генерации (всё необязательно, по умолчанию - прежняя шахта)
export const MINE_PARAMS = [
  ['size', 'Масштаб карты', 0.5, 2, 0.1, 1],
  ['chamber', 'Размер залов', 0.5, 1.8, 0.1, 1],
  ['tunnel', 'Ширина туннелей', 0.6, 1.6, 0.1, 1],
  ['branches', 'Слепые ответвления', 0, 20, 1, 6],
  ['density', 'Плотность залежей', 0.2, 3, 0.1, 1],
  ['rough', 'Неровность стен', 0, 3, 0.1, 1],
];
export const mineDefaults = () => Object.fromEntries(MINE_PARAMS.map((p) => [p[0], p[5]]));

export class Mine {
  constructor(seed = 1337, opts = {}) {
    this.seed = seed | 0;
    this.opts = { ...mineDefaults(), ...(opts || {}) };
    this.caps = [];       // {a:[x,y,z], b:[x,y,z], r}
    this.zones = [];      // {id, ore, center:[x,y,z], radius, color}
    this.deposits = [];   // {ore, pos:[x,y,z], normal:[x,y,z], zone}
    this.bounds = null;
    this.layout();
    this.placeDeposits();
  }

  /* ---------------- компоновка ---------------- */
  layout() {
    const r = rng(this.seed);
    const J = (a) => (r() - 0.5) * 2 * a;
    const chamber = (zi, x, z, rad, y = 2.4) => {
      const c = { ...ZONES[zi], center: [x, y, z], radius: rad };
      this.zones.push(c);
      this.caps.push({ a: [x, y, z], b: [x + J(1), y + J(0.4), z + J(1)], r: rad });
      // несколько боковых карманов
      const n = 3 + Math.floor(r() * 3);
      for (let i = 0; i < n; i++) {
        const ang = r() * Math.PI * 2, d = rad * (0.5 + r() * 0.6);
        const px = x + Math.cos(ang) * d, pz = z + Math.sin(ang) * d, py = y + J(0.8);
        this.caps.push({ a: [px, py, pz], b: [px + J(2), py + J(0.5), pz + J(2)], r: rad * (0.35 + r() * 0.25) });
      }
      return c;
    };
    const tunnel = (p, q, rad) => {
      // ломаная с шумом, сегменты ~6 м
      const dx = q[0] - p[0], dz = q[2] - p[2], len = Math.hypot(dx, dz), n = Math.max(2, Math.round(len / 6));
      let prev = [p[0], 1.3, p[2]];
      for (let i = 1; i <= n; i++) {
        const t = i / n;
        const cur = [p[0] + dx * t + (i < n ? J(2) : 0), 1.3 + J(0.25) + Math.sin(t * Math.PI) * 0.3, p[2] + dz * t + (i < n ? J(2) : 0)];
        if (i === n) { cur[0] = q[0]; cur[2] = q[2]; }
        this.caps.push({ a: prev, b: cur, r: rad * (1.15 + r() * 0.2) });
        prev = cur;
      }
    };
    const SZ = this.opts.size, CR = this.opts.chamber, TR = this.opts.tunnel;
    const entry = chamber(0, 0, 0, 5.5 * CR, 2.6);
    const gold = chamber(1, 30 * SZ, 6 * SZ, 6 * CR, 2.4);
    const sapph = chamber(2, 56 * SZ, -14 * SZ, 6.5 * CR, 2.6);
    const dia = chamber(3, 34 * SZ, 42 * SZ, 6.5 * CR, 2.6);
    const emer = chamber(4, 76 * SZ, 24 * SZ, 7.5 * CR, 3);
    tunnel(entry.center, gold.center, 2.1 * TR);
    tunnel(gold.center, sapph.center, 2.0 * TR);
    tunnel(entry.center, [10 * SZ, 0, 26 * SZ], 2.0 * TR); tunnel([10 * SZ, 0, 26 * SZ], dia.center, 2.0 * TR);
    tunnel(dia.center, emer.center, 1.9 * TR);
    tunnel(sapph.center, emer.center, 1.9 * TR);
    tunnel(gold.center, dia.center, 1.8 * TR);           // перемычка
    // слепые ответвления
    for (let i = 0; i < Math.round(this.opts.branches); i++) {
      const base = this.zones[Math.floor(r() * this.zones.length)].center, ang = r() * Math.PI * 2, len = 9 + r() * 10;
      tunnel(base, [base[0] + Math.cos(ang) * len, 0, base[2] + Math.sin(ang) * len], 1.5 * TR);
    }
    // границы поля
    let mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9];
    for (const c of this.caps) for (const p of [c.a, c.b]) for (let k = 0; k < 3; k++) { mn[k] = Math.min(mn[k], p[k] - c.r - 2); mx[k] = Math.max(mx[k], p[k] + c.r + 2); }
    mn[1] = -1.5; mx[1] = Math.min(mx[1], 11);
    this.bounds = { mn, mx };
    // порядок для быстрого отсева
    this.capsAABB = this.caps.map((c) => ({ c, lo: [Math.min(c.a[0], c.b[0]) - c.r - 1.5, Math.min(c.a[1], c.b[1]) - c.r - 1.5, Math.min(c.a[2], c.b[2]) - c.r - 1.5], hi: [Math.max(c.a[0], c.b[0]) + c.r + 1.5, Math.max(c.a[1], c.b[1]) + c.r + 1.5, Math.max(c.a[2], c.b[2]) + c.r + 1.5] }));
    this.spawn = [0, 0.4, 0];
    this.recycler = { pos: [-2.9, 0, -2.2], rotY: 0.6 };
  }

  /* ---------------- поле ---------------- */
  floorY(x, z) { return 0.04 * vnoise(x * 0.25, 0, z * 0.25, this.seed + 5); }

  f(x, y, z) {
    let m = -1e9, acc = 0, any = false;
    const k = 0.7;
    for (let i = 0; i < this.capsAABB.length; i++) {
      const e = this.capsAABB[i];
      if (x < e.lo[0] || x > e.hi[0] || y < e.lo[1] || y > e.hi[1] || z < e.lo[2] || z > e.hi[2]) continue;
      const c = e.c, ax = c.a[0], ay = c.a[1], az = c.a[2];
      const bx = c.b[0] - ax, by = c.b[1] - ay, bz = c.b[2] - az;
      const l2 = bx * bx + by * by + bz * bz;
      let t = l2 > 1e-9 ? ((x - ax) * bx + (y - ay) * by + (z - az) * bz) / l2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const d = Math.hypot(x - (ax + bx * t), y - (ay + by * t), z - (az + bz * t));
      const v = c.r - d;
      if (!any) { m = v; any = true; }
      else { const h = clamp(0.5 + 0.5 * (v - m) / k, 0, 1); m = m * (1 - h) + v * h + k * h * (1 - h); }   // гладкий max
    }
    if (!any) return -3;
    const rough = (vnoise(x * 0.3, y * 0.3, z * 0.3, this.seed) * 0.2 + vnoise(x * 0.9, y * 0.9, z * 0.9, this.seed + 9) * 0.05) * this.opts.rough;
    m += rough;
    // плоский пол (без шума) и скруглённый стык со стенами: гладкий min
    const fl = y - this.floorY(x, z);
    const kf = 0.4, h = clamp(0.5 + 0.5 * (m - fl) / kf, 0, 1);
    return m * (1 - h) + fl * h - kf * h * (1 - h);
  }

  grad(x, y, z, out) {
    const e = 0.06;
    out[0] = this.f(x + e, y, z) - this.f(x - e, y, z);
    out[1] = this.f(x, y + e, z) - this.f(x, y - e, z);
    out[2] = this.f(x, y, z + e) - this.f(x, y, z - e);
    const l = Math.hypot(out[0], out[1], out[2]);
    return l / (2 * e);   // |grad f|
  }

  /* ---------------- столкновения ---------------- */
  // p изменяется; normalOut - [x,y,z]. true, если была коллизия.
  resolveSphere(p, r, normalOut, iterations = 3) {
    const g = this._g || (this._g = [0, 0, 0]);
    let hit = false;
    for (let it = 0; it < iterations; it++) {
      const f = this.f(p[0], p[1], p[2]);
      if (f >= r) break;
      const gl = this.grad(p[0], p[1], p[2], g);
      if (gl < 1e-4) break;
      const inv = 1 / (gl * 2 * 0.06);
      const nx = g[0] * inv, ny = g[1] * inv, nz = g[2] * inv;
      const nl = Math.hypot(nx, ny, nz) || 1;
      let d = (r - f / Math.max(0.4, gl));
      d = clamp(d, 0, 0.35);
      p[0] += (nx / nl) * d; p[1] += (ny / nl) * d; p[2] += (nz / nl) * d;
      if (normalOut) { normalOut[0] = nx / nl; normalOut[1] = ny / nl; normalOut[2] = nz / nl; }
      hit = true;
    }
    return hit;
  }

  // Луч: шагаем по полю. Возвращает t до поверхности или -1.
  raycast(ox, oy, oz, dx, dy, dz, maxDist) {
    let t = 0, prevF = this.f(ox, oy, oz);
    if (prevF <= 0) return 0;
    while (t < maxDist) {
      const step = clamp(prevF * 0.7, 0.05, 0.6);
      t += step;
      const f = this.f(ox + dx * t, oy + dy * t, oz + dz * t);
      if (f <= 0) {
        let lo = t - step, hi = t;
        for (let i = 0; i < 8; i++) { const mid = (lo + hi) / 2; if (this.f(ox + dx * mid, oy + dy * mid, oz + dz * mid) <= 0) hi = mid; else lo = mid; }
        return hi;
      }
      prevF = f;
    }
    return -1;
  }

  /* ---------------- залежи ---------------- */
  placeDeposits() {
    const r = rng(this.seed * 7 + 3), g = [0, 0, 0];
    for (const z of this.zones) {
      if (!z.ore) continue;
      const want = Math.max(0, Math.round((z.id === 'emerald' ? 12 : 14) * this.opts.density));
      let tries = 0, placed = 0;
      while (placed < want && tries++ < 400) {
        const ang = r() * Math.PI * 2, el = (r() - 0.25) * 0.9;
        const dir = [Math.cos(ang) * Math.cos(el), Math.sin(el), Math.sin(ang) * Math.cos(el)];
        const t = this.raycast(z.center[0], z.center[1] - 0.2, z.center[2], dir[0], dir[1], dir[2], z.radius * 2.2);
        if (t < 0.5) continue;
        const px = z.center[0] + dir[0] * t, py = z.center[1] - 0.2 + dir[1] * t, pz = z.center[2] + dir[2] * t;
        if (py < 0.2 || py > 4.5) continue;
        this.grad(px, py, pz, g);
        const nl = Math.hypot(g[0], g[1], g[2]) || 1;
        const nrm = [g[0] / nl, g[1] / nl, g[2] / nl];
        // не рядом с другими залежами
        let ok = true;
        for (const d of this.deposits) if (Math.hypot(d.pos[0] - px, d.pos[1] - py, d.pos[2] - pz) < 1.6) { ok = false; break; }
        if (!ok) continue;
        this.deposits.push({ ore: z.ore, zone: z.id, pos: [px - nrm[0] * 0.08, py - nrm[1] * 0.08, pz - nrm[2] * 0.08], normal: nrm });
        placed++;
      }
    }
  }

  /* ---------------- меш (surface nets) ---------------- */
  buildMesh(THREE, cell = 0.5) {
    const { mn, mx } = this.bounds;
    const nx = Math.ceil((mx[0] - mn[0]) / cell) + 1, ny = Math.ceil((mx[1] - mn[1]) / cell) + 1, nz = Math.ceil((mx[2] - mn[2]) / cell) + 1;
    const vals = new Float32Array(nx * ny * nz).fill(-3);
    const idx = (i, j, k) => i + nx * (j + ny * k);
    const mark = new Uint8Array(nx * ny * nz);
    for (const e of this.capsAABB) {
      const i0 = Math.max(0, Math.floor((e.lo[0] - mn[0]) / cell)), i1 = Math.min(nx - 1, Math.ceil((e.hi[0] - mn[0]) / cell));
      const j0 = Math.max(0, Math.floor((e.lo[1] - mn[1]) / cell)), j1 = Math.min(ny - 1, Math.ceil((e.hi[1] - mn[1]) / cell));
      const k0 = Math.max(0, Math.floor((e.lo[2] - mn[2]) / cell)), k1 = Math.min(nz - 1, Math.ceil((e.hi[2] - mn[2]) / cell));
      for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) mark[idx(i, j, k)] = 1;
    }
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const id = idx(i, j, k);
      if (mark[id]) vals[id] = this.f(mn[0] + i * cell, mn[1] + j * cell, mn[2] + k * cell);
    }
    const vmap = new Int32Array((nx - 1) * (ny - 1) * (nz - 1)).fill(-1);
    const cidx = (i, j, k) => i + (nx - 1) * (j + (ny - 1) * k);
    const pos = [], nor = [], col = [];
    const corner = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
    const edges = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
    for (let k = 0; k < nz - 1; k++) for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
      const v = [];
      let mask = 0;
      for (let c = 0; c < 8; c++) { const val = vals[idx(i + corner[c][0], j + corner[c][1], k + corner[c][2])]; v.push(val); if (val > 0) mask |= 1 << c; }
      if (mask === 0 || mask === 255) continue;
      let sx = 0, sy = 0, sz = 0, n = 0;
      for (const [a, b] of edges) {
        if ((v[a] > 0) === (v[b] > 0)) continue;
        const t = v[a] / (v[a] - v[b]);
        sx += corner[a][0] + (corner[b][0] - corner[a][0]) * t;
        sy += corner[a][1] + (corner[b][1] - corner[a][1]) * t;
        sz += corner[a][2] + (corner[b][2] - corner[a][2]) * t;
        n++;
      }
      const x = mn[0] + (i + sx / n) * cell, y = mn[1] + (j + sy / n) * cell, z = mn[2] + (k + sz / n) * cell;
      vmap[cidx(i, j, k)] = pos.length / 3;
      pos.push(x, y, z);
      let gx = 0, gy = 0, gz = 0;
      for (let c = 0; c < 8; c++) { const sgn = v[c]; gx += (corner[c][0] ? 1 : -1) * sgn; gy += (corner[c][1] ? 1 : -1) * sgn; gz += (corner[c][2] ? 1 : -1) * sgn; }
      const gl = Math.hypot(gx, gy, gz) || 1;
      nor.push(gx / gl, gy / gl, gz / gl);
      // цвет: ближайшая зона + шум
      let best = this.zones[0], bd = 1e9;
      for (const zn of this.zones) { const d = Math.hypot(zn.center[0] - x, zn.center[2] - z) - zn.radius * 1.4; if (d < bd) { bd = d; best = zn; } }
      const w = clamp(1 - bd / 12, 0, 1) * 0.9, base = ZONES[0].color;
      const shade = 0.78 + 0.35 * (vnoise(x * 1.7, y * 1.7, z * 1.7, this.seed + 21) * 0.5 + 0.5);
      col.push((base[0] + (best.color[0] - base[0]) * w) * shade, (base[1] + (best.color[1] - base[1]) * w) * shade, (base[2] + (best.color[2] - base[2]) * w) * shade);
    }
    const index = [];
    const quad = (a, b, c, d, flip) => { if (a < 0 || b < 0 || c < 0 || d < 0) return; if (flip) index.push(a, c, b, a, d, c); else index.push(a, b, c, a, c, d); };
    for (let k = 1; k < nz - 1; k++) for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
      const a = vals[idx(i, j, k)] > 0;
      // ось X
      let b = vals[idx(i + 1, j, k)] > 0;
      if (a !== b) quad(vmap[cidx(i, j - 1, k - 1)], vmap[cidx(i, j, k - 1)], vmap[cidx(i, j, k)], vmap[cidx(i, j - 1, k)], a);
      b = vals[idx(i, j + 1, k)] > 0;
      if (a !== b) quad(vmap[cidx(i - 1, j, k - 1)], vmap[cidx(i - 1, j, k)], vmap[cidx(i, j, k)], vmap[cidx(i, j, k - 1)], a);
      b = vals[idx(i, j, k + 1)] > 0;
      if (a !== b) quad(vmap[cidx(i - 1, j - 1, k)], vmap[cidx(i, j - 1, k)], vmap[cidx(i, j, k)], vmap[cidx(i - 1, j, k)], a);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.setIndex(index);
    const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0, side: THREE.DoubleSide }));
    return mesh;
  }
}
