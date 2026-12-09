// Рэгдолл манекена: перенос физики расчленения из Sandbox Monkeys на нашу модель.
// 12 верле-точек, дистанционные связи, шарниры локтей, мягкая шея, "сырная" тягучесть
// удерживаемой конечности и разрыв по порогу растяжения (CFG.tearArm / CFG.tearHead).
//
// Точки: 0 таз, 1 грудь (основание шеи), 2/3 левое/правое плечо, 4 точка живота (объём),
// 5 голова, 6/7/8 корень/локоть/кисть левой руки, 9/10/11 - правой.

export const RAG_DT = 1 / 90;
export const HM = [1.2, 1.2, 1.2, 1.2, 1.2, 0.35, 0.2, 0.2, 0.2, 0.2, 0.2, 0.2];   // "масса" для хвата
const PR = [0.125, 0.14, 0.085, 0.085, 0.045, 0.13, 0.05, 0.055, 0.06, 0.05, 0.055, 0.06];
const PW = [0.15, 0.1, 0.12, 0.12, 0.2, 0.55, 0.55, 0.8, 0.9, 0.55, 0.8, 0.9];
const FRK = 0.3;
const SURF = {
  normal: { fr: 0.7, bo: 0.1 }, slippery: { fr: 0.03, bo: 0.15 }, bouncy: { fr: 0.6, bo: 0.9 },
  sticky: { fr: 1, bo: 0 },
};

export const RAG_DEFAULTS = { tearArm: 0.34, tearHead: 0.5, stiff: 0.4, cheese: 0.02 };

export class Rag {
  // d - манекен (стоит), CFG - общий конфиг, world - мир для столкновений
  constructor(THREE, d, CFG, world) {
    this.THREE = THREE; this.CFG = CFG; this.world = world;
    const V = (x, y, z) => new THREE.Vector3(x, y, z);
    this.V = V;
    const A = d.av;
    this.P = [];
    for (let i = 0; i < 12; i++) this.P.push({ p: V(0, 0, 0), o: V(0, 0, 0), r: PR[i], w: PW[i], hit: 0, nx: 0, ny: 1, nz: 0 });
    const up = V(0, 1, 0).applyQuaternion(d.bodyQ);
    const fwd = V(0, 0, -1).applyQuaternion(d.bodyQ);
    const chest = A.segs[0].position.clone();
    const set = (i, v) => { this.P[i].p.copy(v); this.P[i].o.copy(v); };
    set(1, chest);
    set(0, chest.clone().addScaledVector(up, -0.46));
    set(2, A.arms[0].shoulderPos); set(3, A.arms[1].shoulderPos);
    set(4, chest.clone().addScaledVector(fwd, 0.16).addScaledVector(up, -0.12));
    set(5, d.headPosition(V(0, 0, 0)));
    for (let s = 0; s < 2; s++) {
      const sh = A.arms[s].shoulderPos;
      set(s ? 9 : 6, sh);
      set(s ? 10 : 7, d.hs[s].elbow);
      set(s ? 11 : 8, d.hs[s].cur);
    }
    const dist = (a, b) => this.P[a].p.distanceTo(this.P[b].p);
    this.NECK = Math.max(0.17, dist(1, 5));
    const L = A.reach / 2;
    this.DC = [[0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3], [4, 1], [4, 0], [4, 2], [4, 3]].map(([a, b]) => [a, b, dist(a, b)]);
    this.DC.push([6, 7, L], [7, 8, L], [9, 10, L], [10, 11, L]);
    this.att = [d.hasArm[0], d.hasArm[1], d.hasHead];
    this.ax = [V(-1, 0, 0), V(-1, 0, 0)];
    this.ua = [V(0, -1, 0), V(0, -1, 0)];
    this.tu = V(0, 1, 0); this.tr = V(1, 0, 0); this.tf = V(0, 0, -1);
    this.hu = V(0, 1, 0); this.hf = V(0, 0, -1); this.hw = V(0, 0, 0);
    this.holds = [];
    this.events = [];
    this.acc = 0;
    this.still = 0; this.asleep = false;
    this.refreshBasis();
    for (let s = 0; s < 2; s++) {
      this.ax[s] = this.tr.clone();
      this.ua[s] = this.P[s ? 10 : 7].p.clone().sub(this.P[s ? 9 : 6].p).normalize();
    }
    this.t = V(0, 0, 0); this.u = V(0, 0, 0);
  }

  wake() { this.asleep = false; this.still = 0; }

  refreshBasis() {
    const P = this.P;
    this.tu.copy(P[1].p).sub(P[0].p).normalize();
    this.tr.copy(P[3].p).sub(P[2].p);
    this.tr.addScaledVector(this.tu, -this.tr.dot(this.tu));
    if (this.tr.lengthSq() < 1e-8) this.tr.set(1, 0, 0);
    this.tr.normalize();
    this.tf.copy(this.tu).cross(this.tr).normalize();     // вперёд = вверх x вправо
  }

  headFrame(dt) {
    const P = this.P;
    if (this.att[2]) {
      this.hu.copy(P[5].p).sub(P[1].p).normalize();
      this.hf.copy(this.tf).addScaledVector(this.hu, -this.tf.dot(this.hu));
      if (this.hf.lengthSq() < 1e-6) this.hf.copy(this.tr);
      this.hf.normalize();
      return;
    }
    const q = P[5];
    if (q.hit) {
      const v = q.p.clone().sub(q.o).multiplyScalar(1 / RAG_DT), n = this.V(q.nx, q.ny, q.nz);
      this.hw.lerp(n.cross(v).multiplyScalar(1 / q.r), 0.2);
    }
    this.hw.multiplyScalar(0.995);
    const ang = this.hw.length() * dt;
    if (ang > 1e-5) {
      const k = this.hw.clone().normalize();
      this.hu.applyAxisAngle(k, ang); this.hf.applyAxisAngle(k, ang);
    }
    this.hu.normalize();
    this.hf.addScaledVector(this.hu, -this.hf.dot(this.hu)).normalize();
  }

  /* ---------- примитивы ---------- */
  dist2(a, b, rest, k) {
    const dx = b.p.x - a.p.x, dy = b.p.y - a.p.y, dz = b.p.z - a.p.z, d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (d < 1e-7) return;
    const ws = a.w + b.w;
    if (ws <= 0) return;
    const f = (d - rest) / d * k / ws;
    a.p.x += dx * f * a.w; a.p.y += dy * f * a.w; a.p.z += dz * f * a.w;
    b.p.x -= dx * f * b.w; b.p.y -= dy * f * b.w; b.p.z -= dz * f * b.w;
  }

  collide(q) {
    const w = this.world, arr = this._arr || (this._arr = [0, 0, 0]);
    arr[0] = q.p.x; arr[1] = q.p.y; arr[2] = q.p.z;
    q.hit = 0;
    if (!w.resolveSphere(arr, q.r, 2)) return;
    let vx = q.p.x - q.o.x, vy = q.p.y - q.o.y, vz = q.p.z - q.o.z;
    q.p.set(arr[0], arr[1], arr[2]);
    const n = w.lastNormal, nx = n[0], ny = n[1], nz = n[2];
    const sf = SURF[(w.lastCollider && w.lastCollider.surface) || 'normal'] || SURF.normal;
    let vn = vx * nx + vy * ny + vz * nz;
    const tx = vx - nx * vn, ty = vy - ny * vn, tz = vz - nz * vn, f = 1 - Math.min(0.9, sf.fr * FRK);
    if (vn < 0) vn = -vn > 0.03 ? -vn * sf.bo : 0;
    vx = tx * f + nx * vn; vy = ty * f + ny * vn; vz = tz * f + nz * vn;
    q.o.set(q.p.x - vx, q.p.y - vy, q.p.z - vz);
    q.hit = 1; q.nx = nx; q.ny = ny; q.nz = nz;
  }

  axisUpdate() {
    const P = this.P;
    for (let s = 0; s < 2; s++) {
      const rt = P[s ? 9 : 6].p, el = P[s ? 10 : 7].p;
      const u = this.u.copy(el).sub(rt), l = u.length();
      if (l < 1e-6) continue;
      u.multiplyScalar(1 / l);
      const uo = this.ua[s], k = uo.clone().cross(u), sn = k.length();
      if (sn > 1e-6) { k.multiplyScalar(1 / sn); this.ax[s].applyAxisAngle(k, Math.atan2(sn, uo.dot(u))); }
      this.ua[s].copy(u);
      const ax = this.ax[s];
      ax.addScaledVector(u, -ax.dot(u));
      if (this.att[s]) {
        const pr = this.tr.clone().addScaledVector(u, -this.tr.dot(u)), pl = pr.length();
        if (pl > 0.4) { pr.multiplyScalar(1 / pl); ax.lerp(pr, 0.5); }
      }
      if (ax.lengthSq() < 1e-8) ax.set(1, 0, 0).addScaledVector(u, -u.x);
      ax.normalize();
    }
  }

  hinge(s) {
    const P = this.P, rt = P[s ? 9 : 6], el = P[s ? 10 : 7], ha = P[s ? 11 : 8], b = this.ax[s];
    const u = el.p.clone().sub(rt.p), f = ha.p.clone().sub(el.p);
    const up = u.clone().addScaledVector(b, -b.dot(u)), fp = f.clone().addScaledVector(b, -b.dot(f));
    if (up.length() < 1e-3 || fp.length() < 1e-3) return;
    const th = Math.atan2(b.dot(up.clone().cross(fp)), up.dot(fp)), tg = Math.max(-0.1, Math.min(2.55, th));
    if (Math.abs(th - tg) < 1e-4) return;
    const f2 = f.clone().applyAxisAngle(b, tg - th);
    const dx = el.p.x + f2.x - ha.p.x, dy = el.p.y + f2.y - ha.p.y, dz = el.p.z + f2.z - ha.p.z;
    ha.p.x += dx * 0.7; ha.p.y += dy * 0.7; ha.p.z += dz * 0.7;
    el.p.x -= dx * 0.3; el.p.y -= dy * 0.3; el.p.z -= dz * 0.3;
  }

  neck(soft) {
    const P = this.P, c = P[1], h = P[5];
    const L = h.p.distanceTo(c.p);
    if (L < 1e-6) return;
    if (L > this.NECK) this.dist2(c, h, this.NECK, this.CFG.stiff * 0.12 * soft);
    else if (L < this.NECK * 0.69) this.dist2(c, h, this.NECK * 0.69, 0.8);
    const tu = c.p.clone().sub(P[0].p).normalize(), v = h.p.clone().sub(c.p), L2 = v.length();
    if (L2 < 1e-6) return;
    v.multiplyScalar(1 / L2);
    const ang = Math.acos(Math.max(-1, Math.min(1, v.dot(tu))));
    if (ang > 1) {
      const k = tu.clone().cross(v), kl = k.length();
      if (kl > 1e-5) {
        k.multiplyScalar(1 / kl);
        const nv = v.clone().applyAxisAngle(k, -(ang - 1));
        const ex = c.p.x + nv.x * L2 - h.p.x, ey = c.p.y + nv.y * L2 - h.p.y, ez = c.p.z + nv.z * L2 - h.p.z;
        h.p.x += ex * 0.7; h.p.y += ey * 0.7; h.p.z += ez * 0.7;
        c.p.x -= ex * 0.3; c.p.y -= ey * 0.3; c.p.z -= ez * 0.3;
      }
    }
  }

  capPush(q, a, b, r) {
    const abx = b.p.x - a.p.x, aby = b.p.y - a.p.y, abz = b.p.z - a.p.z, ab2 = abx * abx + aby * aby + abz * abz || 1;
    const t = Math.max(0, Math.min(1, ((q.p.x - a.p.x) * abx + (q.p.y - a.p.y) * aby + (q.p.z - a.p.z) * abz) / ab2));
    const dx = q.p.x - (a.p.x + abx * t), dy = q.p.y - (a.p.y + aby * t), dz = q.p.z - (a.p.z + abz * t);
    const d = Math.hypot(dx, dy, dz), R = r + q.r;
    if (d < R && d > 1e-6) { const f = (R - d) / d; q.p.x += dx * f; q.p.y += dy * f; q.p.z += dz * f; }
  }

  /* ---------- шаг ---------- */
  step(dt) {
    const P = this.P, CFG = this.CFG, g = (CFG.GRAVITY || 9.8) * 1.25 * dt * dt;
    this.axisUpdate();
    const sf = [1, 1, 1];
    let held = -1;
    for (const h of this.holds) {
      held = h.i;
      sf[h.i === 5 ? 2 : h.i >= 9 ? 1 : h.i >= 6 ? 0 : 2] = CFG.cheese;
    }
    let moved = 0;
    for (let pi = 0; pi < 12; pi++) {
      const q = P[pi], dm = held >= 0 && pi !== held ? 0.9 : 0.998;
      let vx = (q.p.x - q.o.x) * dm, vy = (q.p.y - q.o.y) * dm, vz = (q.p.z - q.o.z) * dm;
      const l = Math.hypot(vx, vy, vz), m = 16 * dt;
      if (l > m) { const k = m / l; vx *= k; vy *= k; vz *= k; }
      moved = Math.max(moved, l);
      q.o.copy(q.p);
      q.p.x += vx; q.p.y += vy - g; q.p.z += vz;
    }
    for (const h of this.holds) {
      const q = P[h.i], dx = h.t.x - q.p.x, dy = h.t.y - q.p.y, dz = h.t.z - q.p.z, L = Math.hypot(dx, dy, dz);
      if (L < 1e-6) continue;
      const f = Math.min(L, h.vmax * dt) / L;
      q.p.x += dx * f; q.p.y += dy * f; q.p.z += dz * f;
    }
    const stiff = CFG.stiff;
    for (let it = 0; it < 7; it++) {
      for (const c of this.DC) this.dist2(P[c[0]], P[c[1]], c[2], 1);
      if (this.att[0]) this.dist2(P[2], P[6], 0, stiff * 0.2 * sf[0]);
      if (this.att[1]) this.dist2(P[3], P[9], 0, stiff * 0.2 * sf[1]);
      if (this.att[2]) this.neck(sf[2]);
      this.hinge(0); this.hinge(1);
      for (const i of [7, 8, 10, 11]) this.capPush(P[i], P[0], P[1], 0.1);
    }
    for (const q of P) this.collide(q);
    this.checkTear();
    // сон: полностью лежащее тело не считаем
    if (moved < 0.0007 && this.holds.length === 0) { if (++this.still > 90) this.asleep = true; } else this.still = 0;
  }

  checkTear() {
    const P = this.P, C = this.CFG;
    if (C.tear === false) return;
    for (let s = 0; s < 2; s++) {
      if (this.att[s] && P[s ? 9 : 6].p.distanceTo(P[s ? 3 : 2].p) > C.tearArm) { this.att[s] = false; this.events.push('arm' + s); }
    }
    if (this.att[2] && P[5].p.distanceTo(P[1].p) - this.NECK > C.tearHead) { this.att[2] = false; this.events.push('head'); }
  }

  // растяжение в долях порога (для эффектов), 0..1+
  stretch(kind) {
    const P = this.P, C = this.CFG;
    if (kind === 'head') return this.att[2] ? Math.max(0, P[5].p.distanceTo(P[1].p) - this.NECK) / C.tearHead : 0;
    const s = +kind[3];
    return this.att[s] ? P[s ? 9 : 6].p.distanceTo(P[s ? 3 : 2].p) / C.tearArm : 0;
  }

  // внешние толчки: линейный (м/с) и угловой (рад/с) относительно центра
  impulse(v, w, center) {
    const P = this.P, dt = RAG_DT;
    for (const q of P) {
      let vx = v.x, vy = v.y, vz = v.z;
      if (w) {
        const rx = q.p.x - center.x, ry = q.p.y - center.y, rz = q.p.z - center.z;
        vx += w.y * rz - w.z * ry; vy += w.z * rx - w.x * rz; vz += w.x * ry - w.y * rx;
      }
      q.o.x -= vx * dt; q.o.y -= vy * dt; q.o.z -= vz * dt;
    }
    this.wake();
  }

  hitPoint(i, v) { const q = this.P[i]; q.o.x -= v.x * RAG_DT; q.o.y -= v.y * RAG_DT; q.o.z -= v.z * RAG_DT; this.wake(); }

  run(frameDt) {
    this.acc += frameDt;
    let n = 0;
    while (this.acc >= RAG_DT && n < 4) {
      this.acc -= RAG_DT; n++;
      if (!this.asleep || this.holds.length) this.step(RAG_DT);
    }
    if (this.acc > RAG_DT * 4) this.acc = 0;
    this.refreshBasis();
    this.headFrame(frameDt);
  }

  center(out) { return out.copy(this.P[0].p).add(this.P[1].p).multiplyScalar(0.5); }
  velocity(out) {
    out.set(0, 0, 0);
    for (const i of [0, 1, 4]) out.add(this.P[i].p).sub(this.P[i].o);
    return out.multiplyScalar(1 / 3 / RAG_DT);
  }
}
