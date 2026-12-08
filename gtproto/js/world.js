// Столкновения: сфера / луч против блоков (в том числе деформированных).
// Чистая математика без three.js, чтобы модуль можно было тестировать отдельно.
//
// Блок = параллелепипед size[3] с поворотом rot (градусы, порядок XYZ как в three.js),
// к которому применена деформация:
//   taper [tx,tz]  - масштаб верхней грани относительно нижней
//   shear [sx,sz]  - смещение верхней грани (метры)
// Для деформированных блоков расчёт приближённый (точен для небольших деформаций).

const D2R = Math.PI / 180;

export function rotMatrix(rxDeg, ryDeg, rzDeg) {
  const x = rxDeg * D2R, y = ryDeg * D2R, z = rzDeg * D2R;
  const a = Math.cos(x), b = Math.sin(x), c = Math.cos(y), d = Math.sin(y), e = Math.cos(z), f = Math.sin(z);
  const ae = a * e, af = a * f, be = b * e, bf = b * f;
  // row-major, соответствует THREE.Euler 'XYZ'
  return [c * e, -c * f, d,
          af + be * d, ae - bf * d, -b * c,
          bf - ae * d, be + af * d, a * c];
}

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

export function makeCollider(o) {
  const size = o.size || [1, 1, 1];
  const taper = o.taper || [1, 1];
  const shear = o.shear || [0, 0];
  const rot = o.rot || [0, 0, 0];
  const c = {
    id: o.id,
    src: o,
    active: o.visible !== false,
    surface: o.surface || 'normal',
    hx: Math.max(0.005, Math.abs(size[0]) / 2),
    hy: Math.max(0.005, Math.abs(size[1]) / 2),
    hz: Math.max(0.005, Math.abs(size[2]) / 2),
    tx: clamp(taper[0], 0.05, 4), tz: clamp(taper[1], 0.05, 4),
    shx: shear[0], shz: shear[1],
    pos: o.pos.slice(),
    R: rotMatrix(rot[0], rot[1], rot[2]),
    aabb: [0, 0, 0, 0, 0, 0],
  };
  c.h = c.hy * 2;
  // AABB по 8 углам
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let ix = -1; ix <= 1; ix += 2) for (let iy = -1; iy <= 1; iy += 2) for (let iz = -1; iz <= 1; iz += 2) {
    const p = deformPoint(c, ix * c.hx, iy * c.hy, iz * c.hz);
    const R = c.R;
    for (let k = 0; k < 3; k++) {
      const w = R[k * 3] * p[0] + R[k * 3 + 1] * p[1] + R[k * 3 + 2] * p[2] + c.pos[k];
      if (w < mn[k]) mn[k] = w;
      if (w > mx[k]) mx[k] = w;
    }
  }
  c.aabb = [mn[0], mn[1], mn[2], mx[0], mx[1], mx[2]];
  return c;
}

export function deformPoint(c, x, y, z) {
  const t = clamp(y / c.h + 0.5, 0, 1);
  const sx = 1 + (c.tx - 1) * t, sz = 1 + (c.tz - 1) * t;
  return [x * sx + c.shx * t, y, z * sz + c.shz * t];
}

function toLocal(c, px, py, pz, out) {
  const vx = px - c.pos[0], vy = py - c.pos[1], vz = pz - c.pos[2], R = c.R;
  out[0] = R[0] * vx + R[3] * vy + R[6] * vz;
  out[1] = R[1] * vx + R[4] * vy + R[7] * vz;
  out[2] = R[2] * vx + R[5] * vy + R[8] * vz;
}

const _l = [0, 0, 0];

export function pointInside(c, px, py, pz) {
  toLocal(c, px, py, pz, _l);
  const t = clamp(_l[1] / c.h + 0.5, 0, 1);
  const sx = Math.max(0.02, 1 + (c.tx - 1) * t), sz = Math.max(0.02, 1 + (c.tz - 1) * t);
  const qx = (_l[0] - c.shx * t) / sx, qz = (_l[2] - c.shz * t) / sz;
  return Math.abs(qx) <= c.hx && Math.abs(_l[1]) <= c.hy && Math.abs(qz) <= c.hz;
}

// Возвращает глубину проникновения (>0) или 0. Нормаль (мировая) пишет в out.
function sphereVsCollider(c, px, py, pz, r, out) {
  toLocal(c, px, py, pz, _l);
  const lx = _l[0], ly = _l[1], lz = _l[2], R = c.R;
  let t = clamp(ly / c.h + 0.5, 0, 1);
  const sx = Math.max(0.02, 1 + (c.tx - 1) * t), sz = Math.max(0.02, 1 + (c.tz - 1) * t);
  const qx = (lx - c.shx * t) / sx, qz = (lz - c.shz * t) / sz;
  const cx = clamp(qx, -c.hx, c.hx), cy = clamp(ly, -c.hy, c.hy), cz = clamp(qz, -c.hz, c.hz);
  let nx, ny, nz, depth;
  if (cx === qx && cy === ly && cz === qz) {
    // центр внутри блока: ближайшая грань
    const dx = c.hx - Math.abs(qx), dy = c.hy - Math.abs(ly), dz = c.hz - Math.abs(qz);
    let fx = qx, fy = ly, fz = qz;
    if (dx <= dy && dx <= dz) fx = qx < 0 ? -c.hx : c.hx;
    else if (dy <= dz) fy = ly < 0 ? -c.hy : c.hy;
    else fz = qz < 0 ? -c.hz : c.hz;
    const p = deformPoint(c, fx, fy, fz);
    const ex = p[0] - lx, ey = p[1] - ly, ez = p[2] - lz;
    const l = Math.hypot(ex, ey, ez);
    if (l > 1e-6) { nx = ex / l; ny = ey / l; nz = ez / l; depth = l + r; }
    else { nx = 0; ny = 1; nz = 0; depth = r; }
  } else {
    const p = deformPoint(c, cx, cy, cz);
    const ex = lx - p[0], ey = ly - p[1], ez = lz - p[2];
    const l2 = ex * ex + ey * ey + ez * ez;
    if (l2 >= r * r) return 0;
    const l = Math.sqrt(l2);
    if (l < 1e-9) { nx = 0; ny = 1; nz = 0; depth = r; }
    else { nx = ex / l; ny = ey / l; nz = ez / l; depth = r - l; }
  }
  out.nx = R[0] * nx + R[1] * ny + R[2] * nz;
  out.ny = R[3] * nx + R[4] * ny + R[5] * nz;
  out.nz = R[6] * nx + R[7] * ny + R[8] * nz;
  out.depth = depth;
  return depth;
}

// Глубина проникновения сферы в коллайдер (для дверей и т.п.), 0 если нет.
const _ov = { nx: 0, ny: 0, nz: 0, depth: 0 };
export function colliderOverlap(c, px, py, pz, r) {
  const a = c.aabb;
  if (px + r < a[0] || px - r > a[3] || py + r < a[1] || py - r > a[4] || pz + r < a[2] || pz - r > a[5]) return 0;
  return sphereVsCollider(c, px, py, pz, r, _ov);
}

export class World {
  constructor() {
    this.colliders = [];
    this.byId = new Map();
    this.lastNormal = [0, 1, 0];
    this.lastCollider = null;
    this.field = null;        // Mine или null
    this._fn = [0, 1, 0];
    this._o = { nx: 0, ny: 0, nz: 0, depth: 0 };
  }

  setObjects(objects) {
    this.colliders = [];
    this.byId.clear();
    for (const o of objects) {
      if (o.type !== 'block' || o.collide === false) continue;
      const c = makeCollider(o);
      this.colliders.push(c);
      this.byId.set(o.id, c);
    }
  }

  addObject(o) {
    const c = makeCollider(o);
    this.colliders.push(c);
    this.byId.set(o.id, c);
    return c;
  }

  moveCollider(id, pos) {
    const c = this.byId.get(id);
    if (!c) return;
    const act = c.active;
    const n = makeCollider({ ...c.src, pos });
    Object.assign(c, n);
    c.active = act;
  }

  setActive(id, active) {
    const c = this.byId.get(id);
    if (c) c.active = active;
  }

  // Выталкивает сферу из блоков. p - массив [x,y,z], изменяется на месте.
  resolveSphere(p, r, iterations = 3) {
    let hit = false;
    let nx = 0, ny = 0, nz = 0;
    const o = this._o;
    for (let it = 0; it < iterations; it++) {
      let any = false;
      for (let i = 0; i < this.colliders.length; i++) {
        const c = this.colliders[i];
        if (!c.active) continue;
        const a = c.aabb;
        if (p[0] + r < a[0] || p[0] - r > a[3] || p[1] + r < a[1] || p[1] - r > a[4] || p[2] + r < a[2] || p[2] - r > a[5]) continue;
        const d = sphereVsCollider(c, p[0], p[1], p[2], r, o);
        if (d > 0) {
          p[0] += o.nx * d; p[1] += o.ny * d; p[2] += o.nz * d;
          nx += o.nx; ny += o.ny; nz += o.nz;
          this.lastCollider = c;
          any = true; hit = true;
        }
      }
      if (this.field && this.field.resolveSphere(p, r, this._fn, 1)) {
        nx += this._fn[0]; ny += this._fn[1]; nz += this._fn[2];
        any = true; hit = true; this.lastCollider = null;
      }
      if (!any) break;
    }
    if (hit) {
      const l = Math.hypot(nx, ny, nz) || 1;
      this.lastNormal[0] = nx / l; this.lastNormal[1] = ny / l; this.lastNormal[2] = nz / l;
    }
    return hit;
  }

  // Луч (d - единичный вектор). Возвращает {t, collider} или null.
  raycast(ox, oy, oz, dx, dy, dz, maxDist) {
    let best = null;
    for (const c of this.colliders) {
      if (!c.active) continue;
      const a = c.aabb;
      let t0 = 0, t1 = maxDist, ok = true;
      const o3 = [ox, oy, oz], d3 = [dx, dy, dz];
      for (let k = 0; k < 3; k++) {
        const lo = a[k], hi = a[k + 3];
        if (Math.abs(d3[k]) < 1e-9) { if (o3[k] < lo || o3[k] > hi) { ok = false; break; } }
        else {
          let ta = (lo - o3[k]) / d3[k], tb = (hi - o3[k]) / d3[k];
          if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; }
          if (ta > t0) t0 = ta;
          if (tb < t1) t1 = tb;
          if (t0 > t1) { ok = false; break; }
        }
      }
      if (!ok) continue;
      if (best && t0 > best.t) continue;
      const step = 0.03;
      let prev = t0, found = -1;
      if (pointInside(c, ox + dx * t0, oy + dy * t0, oz + dz * t0)) found = t0;
      else {
        for (let t = t0 + step; t <= t1 + step; t += step) {
          const tt = Math.min(t, t1);
          if (pointInside(c, ox + dx * tt, oy + dy * tt, oz + dz * tt)) {
            let lo = prev, hi = tt;
            for (let i = 0; i < 8; i++) {
              const mid = (lo + hi) / 2;
              if (pointInside(c, ox + dx * mid, oy + dy * mid, oz + dz * mid)) hi = mid; else lo = mid;
            }
            found = hi;
            break;
          }
          prev = tt;
          if (tt >= t1) break;
        }
      }
      if (found >= 0 && (!best || found < best.t)) best = { t: found, collider: c };
    }
    if (this.field) {
      const t = this.field.raycast(ox, oy, oz, dx, dy, dz, best ? best.t : maxDist);
      if (t >= 0 && (!best || t < best.t)) best = { t, collider: null };
    }
    return best;
  }
}
