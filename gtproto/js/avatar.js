// Горилла: голова (= шлем), торс из сегментов (наклоняется за головой),
// руки на двухкостном IK (всегда достают до контроллеров), кисти с тремя пальцами.
// Все размеры в метрах. Лицо модели смотрит в -Z (как камера).

import { makeTextureCanvas } from './common.js';
import { MonkeySkin } from './monkey.js';

// Настройки кисти. Если на твоём контроллере кисть повёрнута не так - меняй эти два угла (градусы).
export const HAND_TILT = { x: -20, y: 0, z: 0 };

const UPPER = 0.30, FORE = 0.30;       // длины костей руки
const SEG = 4, SEG_LEN = 0.115;        // сегменты торса
const R_TOP = [0.150, 0.158, 0.140, 0.118, 0.098]; // радиусы на стыках

const matCache = new Map();
function getMats(THREE, opts) {
  const key = (opts.fur || '#8b9099') + (opts.skin || '#d9a2a8');
  if (matCache.has(key)) return matCache.get(key);
  const furTex = new THREE.CanvasTexture(makeTextureCanvas('fur', 128));
  furTex.wrapS = furTex.wrapT = THREE.RepeatWrapping;
  furTex.repeat.set(2, 2);
  furTex.colorSpace = THREE.SRGBColorSpace;
  const m = {
    fur: new THREE.MeshStandardMaterial({ color: opts.fur || '#8b9099', map: furTex, roughness: 1 }),
    skin: new THREE.MeshStandardMaterial({ color: opts.skin || '#d9a2a8', roughness: 0.85 }),
    dark: new THREE.MeshStandardMaterial({ color: '#16181b', roughness: 0.35 }),
    white: new THREE.MeshBasicMaterial({ color: '#f2f2f2' }),
  };
  matCache.set(key, m);
  return m;
}

const sph = (THREE, r, mat, sx = 1, sy = 1, sz = 1, x = 0, y = 0, z = 0) => {
  const m = new THREE.Mesh(new THREE.SphereGeometry(r, 18, 14), mat);
  m.scale.set(sx, sy, sz); m.position.set(x, y, z);
  return m;
};

/* ------------------------------ Голова ------------------------------ */

export function buildHeadModel(THREE, mats) {
  const head = new THREE.Group();
  const m = new THREE.Group();            // смещение: глаза ≈ в точке камеры
  m.position.set(0, -0.015, 0.09);
  head.add(m);
  m.add(sph(THREE, 0.125, mats.fur, 1, 0.97, 0.97));                       // череп
  m.add(sph(THREE, 0.098, mats.skin, 1, 0.9, 0.5, 0, -0.012, -0.082));      // лицевая маска
  m.add(sph(THREE, 0.048, mats.skin, 1, 0.78, 0.8, 0, -0.05, -0.113));      // морда
  for (const s of [-1, 1]) {
    m.add(sph(THREE, 0.0075, mats.dark, 1, 1, 1, s * 0.014, -0.045, -0.15));       // ноздри
    m.add(sph(THREE, 0.038, mats.skin, 1, 1, 0.55, s * 0.042, 0.018, -0.108));     // веки/круг глаза
    m.add(sph(THREE, 0.027, mats.dark, 1, 1, 0.8, s * 0.042, 0.018, -0.122));      // глаз
    m.add(sph(THREE, 0.006, mats.white, 1, 1, 1, s * 0.05, 0.027, -0.145));        // блик
    const ear = sph(THREE, 0.034, mats.skin, 0.45, 1, 0.9, s * 0.126, -0.005, 0.0);
    m.add(ear);
  }
  const mouth = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.004, 0.004), mats.dark);
  mouth.position.set(0, -0.068, -0.147);
  m.add(mouth);
  m.add(sph(THREE, 0.06, mats.fur, 1.1, 0.5, 1, 0, 0.09, -0.02));            // лоб/гребень
  return head;
}

/* ------------------------------ Кисть ------------------------------- */
// Правая кисть в системе контроллера: пальцы вдоль -Z, большой вверх (+Y), ладонь смотрит в -X.
// Левая - зеркальное отражение (scale.x = -1).

const FINGER_MAX = { index: [1.15, 1.35, 0.95], middle: [1.15, 1.35, 0.95], thumb: [0.7, 0.95] };

export function buildHandModel(THREE, mats, mirror) {
  const root = new THREE.Group();
  const model = new THREE.Group();
  root.add(model);
  if (mirror) model.scale.x = -1;

  model.add(sph(THREE, 1, mats.fur, 0.021, 0.046, 0.05, 0, 0, -0.04));                   // ладонь
  model.add(sph(THREE, 1, mats.skin, 0.006, 0.034, 0.038, -0.017, 0, -0.045));           // подушечка ладони

  const fingers = {};
  const tips = {};

  const makeFinger = (name, base, lens, radius, tilt) => {
    const pivots = [];
    let parent = model;
    const baseG = new THREE.Group();
    baseG.position.set(base[0], base[1], base[2]);
    if (tilt) baseG.rotation.x = tilt;
    model.add(baseG);
    parent = baseG;
    lens.forEach((len, i) => {
      const piv = new THREE.Group();
      if (i > 0) piv.position.z = -lens[i - 1];
      const geo = new THREE.CapsuleGeometry(radius * (1 - i * 0.08), len, 4, 8);
      geo.rotateX(-Math.PI / 2);
      geo.translate(0, 0, -len / 2);
      piv.add(new THREE.Mesh(geo, mats.fur));
      parent.add(piv);
      pivots.push(piv);
      parent = piv;
    });
    const tip = new THREE.Object3D();
    tip.position.z = -lens[lens.length - 1] - radius * 0.4;
    parent.add(tip);
    fingers[name] = pivots;
    tips[name] = tip;
  };

  makeFinger('index', [0, 0.017, -0.082], [0.036, 0.03, 0.026], 0.0115, 0);
  makeFinger('middle', [0, -0.017, -0.086], [0.04, 0.033, 0.028], 0.0118, 0);
  makeFinger('thumb', [0, 0.04, -0.03], [0.036, 0.031], 0.0125, 0.62);

  const hand = {
    root, model, fingers, tips,
    // 0..1 для каждого пальца
    curl: [0.05, 0.05, 0.05],
    setCurl(thumb, index, middle) {
      hand.curl[0] = thumb; hand.curl[1] = index; hand.curl[2] = middle;
      const apply = (name, c) => {
        const mx = FINGER_MAX[name];
        fingers[name].forEach((p, i) => { p.rotation.y = c * mx[i]; });
      };
      apply('thumb', thumb); apply('index', index); apply('middle', middle);
    },
  };
  hand.setCurl(0.05, 0.05, 0.05);
  return hand;
}

/* ------------------------- Куски для отрыва ------------------------- */

export function buildArmPiece(THREE, opts = {}, mirror = false) {
  const mats = getMats(THREE, opts);
  const g = new THREE.Group();
  const up = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.062, UPPER, 10).rotateX(-Math.PI / 2).translate(0, 0, -UPPER / 2), mats.fur);
  const fo = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.052, FORE, 10).rotateX(-Math.PI / 2).translate(0, 0, -FORE / 2), mats.fur);
  fo.position.z = -UPPER;
  fo.rotation.y = 0.35;
  g.add(up, fo);
  g.add(sph(THREE, 0.064, mats.fur, 1, 1, 1, 0, 0, 0));
  const hand = buildHandModel(THREE, mats, mirror);
  hand.setCurl(0.5, 0.5, 0.5);
  hand.root.position.set(-Math.sin(0.35) * FORE, 0, -UPPER - Math.cos(0.35) * FORE - 0.04);
  hand.root.rotation.y = 0.35;
  g.add(hand.root);
  g.position.z = 0;
  const wrap = new THREE.Group();
  g.position.z = UPPER * 0.5;
  wrap.add(g);
  return wrap;
}

export function buildHeadPiece(THREE, opts = {}) {
  const mats = getMats(THREE, opts);
  const g = new THREE.Group();
  const h = buildHeadModel(THREE, mats);
  h.children[0].position.set(0, 0, 0);
  g.add(h);
  return g;
}

/* ------------------------------ Горилла ----------------------------- */

const _v = (THREE) => new THREE.Vector3();

export class Avatar {
  constructor(THREE, opts = {}) {
    this.THREE = THREE;
    this.opts = opts;
    const mats = this.mats = getMats(THREE, opts);
    this.root = new THREE.Group();
    this.bodyYaw = null;

    this.head = buildHeadModel(THREE, mats);
    this.root.add(this.head);

    // торс
    this.segs = [];
    for (let i = 0; i < SEG; i++) {
      const g = new THREE.Group();
      const cyl = new THREE.Mesh(new THREE.CylinderGeometry(R_TOP[i], R_TOP[i + 1], 1, 14, 1), mats.fur);
      cyl.position.y = -SEG_LEN / 2;
      cyl.scale.set(1.05, SEG_LEN, 0.82);
      g.add(cyl);
      const joint = sph(THREE, R_TOP[i + 1], mats.fur, 1.05, 1, 0.82, 0, -SEG_LEN, 0);
      g.add(joint);
      if (i === 0) g.add(sph(THREE, R_TOP[0], mats.fur, 1.05, 0.6, 0.82, 0, 0, 0));
      if (i === 0) g.add(sph(THREE, 1, mats.skin, 0.112, 0.145, 0.05, 0, -0.065, -0.118));   // грудь
      if (i === 1) g.add(sph(THREE, 1, mats.skin, 0.105, 0.125, 0.048, 0, -0.058, -0.108));  // живот
      this.root.add(g);
      this.segs.push(g);
    }

    // руки
    this.arms = [0, 1].map((h) => {
      const arm = new THREE.Group();
      const mk = (r0, r1) => {
        const holder = new THREE.Group();
        const geo = new THREE.CylinderGeometry(r1, r0, 1, 10);
        geo.translate(0, 0.5, 0);
        holder.add(new THREE.Mesh(geo, mats.fur));
        return holder;
      };
      const upper = mk(0.062, 0.05), fore = mk(0.05, 0.04);
      const shoulder = sph(THREE, 0.068, mats.fur), elbow = sph(THREE, 0.052, mats.fur), wrist = sph(THREE, 0.044, mats.fur);
      arm.add(upper, fore, shoulder, elbow, wrist);
      const hand = buildHandModel(THREE, mats, h === 0);   // 0 - левая
      this.root.add(arm);
      this.root.add(hand.root);
      return { arm, upper, fore, shoulder, elbow, wrist, hand, shoulderPos: _v(THREE), elbowPos: _v(THREE) };
    });

    this.headPos = _v(THREE);
    this.neck = _v(THREE);
    this.neckLink = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.1, 1, 10), mats.fur);
    this.neckLink.visible = false;
    this.root.add(this.neckLink);
    this._neckOffset = _v(THREE);
    this._headBottom = _v(THREE);
    this._neckDir = _v(THREE);
    this._up = new THREE.Vector3(0, 1, 0);
    this.armVisible = [true, true];
    this._q = new THREE.Quaternion();
    this._e = new THREE.Euler();
    this.reach = UPPER + FORE;
    this.skin = null;
    this.headVis = true;
    Avatar.instances.push(typeof WeakRef !== 'undefined' ? new WeakRef(this) : { deref: () => this });
    if (Avatar.proto) this._attachSkin();
  }

  static installSkin(proto) {
    Avatar.proto = proto;
    Avatar.instances = Avatar.instances.filter((r) => r.deref());
    for (const r of Avatar.instances) { const av = r.deref(); if (av && !av.skin) av._attachSkin(); }
  }

  _attachSkin() {
    try {
      this.skin = new MonkeySkin(this.THREE, Avatar.proto);
      this.root.add(this.skin.holder);
      this.skin.setHeadVisible(this.headVis);
      this.skin.setArmVisible(0, this.armVisible[0]); this.skin.setArmVisible(1, this.armVisible[1]);
      this.head.visible = false;
      for (const g of this.segs) g.visible = false;
      for (const A of this.arms) { A.arm.visible = false; A.hand.root.visible = false; }
      this.neckLink.visible = false;
      this._skinUpdate();
    } catch (e) {
      console.warn('скин обезьяны отключён', e);
      if (this.skin) this.skin.dispose();
      this.skin = null;
      this.head.visible = this.headVis;
      for (const g of this.segs) g.visible = true;
      for (let h = 0; h < 2; h++) this.setArmVisible(h, this.armVisible[h]);
    }
  }

  _skinUpdate() {
    if (!this.skin) return;
    try { this.skin.update(this); } catch (e) { console.warn('скин: ошибка обновления, откат на примитивы', e); this.skin.dispose(); this.skin = null; this.head.visible = this.headVis; for (const g of this.segs) g.visible = true; for (let h = 0; h < 2; h++) this.setArmVisible(h, this.armVisible[h]); }
  }

  setHeadVisible(v) { this.headVis = v; if (this.skin) this.skin.setHeadVisible(v); else this.head.visible = v; }
  setArmVisible(h, v) {
    this.armVisible[h] = v;
    if (this.skin) { this.skin.setArmVisible(h, v); return; }
    this.arms[h].arm.visible = v; this.arms[h].hand.root.visible = v;
  }
  tipWorld(h, finger, out) { return this.arms[h].hand.tips[finger].getWorldPosition(out); }
  get hands() { return this.arms.map((a) => a.hand); }

  setElbows(points) {
    const THREE = this.THREE;
    for (let h = 0; h < 2; h++) {
      const A = this.arms[h], elbow = points[h], shoulder = A.shoulderPos, wrist = A.wrist.position;
      const place = (holder, from, to) => {
        const direction = new THREE.Vector3().subVectors(to, from);
        const length = direction.length();
        holder.position.copy(from);
        holder.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.divideScalar(length || 1));
        holder.scale.set(1, length, 1);
      };
      place(A.upper, shoulder, elbow);
      place(A.fore, elbow, wrist);
      A.elbow.position.copy(elbow);
      A.elbowPos.copy(elbow);
    }
    this.root.updateMatrixWorld(true);
    this._skinUpdate();
  }

  // head: {pos, quat}; hands: [{pos, quat, curl:[thumb,index,middle]}, ...] (0 - левая)
  setPose(head, hands, dt = 0.016, bodyAnchor = head.pos, torsoQuaternion = head.quat, rig = null) {
    const THREE = this.THREE;
    // устойчивые yaw/pitch/roll без переворота при взгляде вниз/вверх
    const tf = this._tf || (this._tf = new THREE.Vector3()), tu = this._tu || (this._tu = new THREE.Vector3()), tr = this._tr || (this._tr = new THREE.Vector3());
    tf.set(0, 0, -1).applyQuaternion(torsoQuaternion);
    tu.set(0, 1, 0).applyQuaternion(torsoQuaternion);
    tr.set(1, 0, 0).applyQuaternion(torsoQuaternion);
    const sg = tf.y < 0 ? 1 : -1;
    let fx = tf.x + sg * tu.x, fz = tf.z + sg * tu.z;
    if (fx * fx + fz * fz < 1e-8) { fx = tf.x; fz = tf.z; }
    const yaw = Math.atan2(-fx, -fz);
    const pitch = Math.asin(THREE.MathUtils.clamp(tf.y, -1, 1));
    const roll = Math.asin(THREE.MathUtils.clamp(tr.y, -1, 1));
    this.bodyYaw = yaw;
    const by = yaw;

    const fwd = rig ? rig.fwd.clone() : new THREE.Vector3(-Math.sin(by), 0, -Math.cos(by));
    const right = rig ? rig.right.clone() : new THREE.Vector3(Math.cos(by), 0, -Math.sin(by));

    // голова
    this.head.position.copy(head.pos);
    this.head.quaternion.copy(head.quat);
    this.headPos.copy(head.pos);

    // наклон корпуса от наклона головы
    const lean = THREE.MathUtils.clamp(-pitch, -1.2, 1.2) * 0.9;
    const side = THREE.MathUtils.clamp(roll, -0.9, 0.9) * 0.8;

    const neck = rig ? this.neck.copy(rig.neck) : this.neck.copy(bodyAnchor).add(this._neckOffset.set(0, -0.165, 0).applyQuaternion(torsoQuaternion));
    const headBottom = this._headBottom.set(0, -0.125, 0).applyQuaternion(head.quat).add(head.pos);
    const neckDir = this._neckDir.subVectors(headBottom, neck);
    const neckLength = neckDir.length();
    this.neckLink.visible = neckLength > 0.09 && !this.skin;
    if (this.neckLink.visible) {
      this.neckLink.position.copy(neck).add(headBottom).multiplyScalar(0.5);
      this.neckLink.quaternion.setFromUnitVectors(this._up, neckDir.normalize());
      this.neckLink.scale.set(1, neckLength, 1);
    }

    const cur = new THREE.Vector3().copy(neck);
    const X = new THREE.Vector3(), Y = new THREE.Vector3(), Z = new THREE.Vector3(), m = new THREE.Matrix4();
    for (let i = 0; i < SEG; i++) {
      const k = 1 - i * 0.22;
      const la = lean * k, sd = side * k;
      const dir = rig ? rig.up.clone().negate() : new THREE.Vector3(0, -Math.cos(la), 0).addScaledVector(fwd, -Math.sin(la)).addScaledVector(right, Math.sin(sd)).normalize();
      Y.copy(dir).negate();
      const back = fwd.clone().negate();
      Z.copy(back).addScaledVector(Y, -back.dot(Y)).normalize();   // назад, ортогонально Y
      X.crossVectors(Y, Z);
      m.makeBasis(X, Y, Z);
      const g = this.segs[i];
      g.position.copy(cur);
      g.quaternion.setFromRotationMatrix(m);
      cur.addScaledVector(dir, SEG_LEN);
      if (i === 0) {
        // плечи - у верха грудной клетки
        for (let h = 0; h < 2; h++) {
          const s = h === 0 ? -1 : 1;
          this.arms[h].shoulderPos.copy(g.position).addScaledVector(X, s * 0.175).addScaledVector(Y, -0.045);
        }
        this._chestX = X.clone();
      }
    }

    // руки
    for (let h = 0; h < 2; h++) {
      const A = this.arms[h], hp = hands[h];
      A.hand.root.position.copy(hp.pos);
      A.hand.root.quaternion.copy(hp.quat);
      A.hand.model.rotation.set(HAND_TILT.x * Math.PI / 180, HAND_TILT.y * Math.PI / 180, HAND_TILT.z * Math.PI / 180);
      A.hand.setCurl(hp.curl[0], hp.curl[1], hp.curl[2]);

      const wristT = new THREE.Vector3(0, 0, 0.055).applyQuaternion(hp.quat).add(hp.pos);
      const sgn = h === 0 ? -1 : 1;
      const pole = (rig ? rig.up.clone().negate() : new THREE.Vector3(0, -1, 0)).addScaledVector(right, sgn * 0.55).addScaledVector(fwd, -0.35);
      this._ik(A, wristT, pole);
    }
    this.root.updateMatrixWorld(true);
    this._skinUpdate();
  }

  _ik(A, target, pole) {
    const THREE = this.THREE;
    const S = A.shoulderPos;
    const to = new THREE.Vector3().subVectors(target, S);
    let dist = to.length();
    if (dist < 1e-4) { to.set(0, -1, 0); dist = 1e-4; }
    const u = to.clone().divideScalar(dist);
    let a = UPPER, b = FORE;
    if (dist > a + b) { const s = dist / (a + b); a *= s; b *= s; }
    else if (dist < 0.08) dist = 0.08;
    const x = (a * a - b * b + dist * dist) / (2 * dist);
    const h = Math.sqrt(Math.max(a * a - x * x, 0));
    const pv = pole.clone().addScaledVector(u, -pole.dot(u));
    if (pv.lengthSq() < 1e-6) pv.set(0, -1, 0).addScaledVector(u, u.y);
    pv.normalize();
    const E = A.elbowPos.copy(S).addScaledVector(u, x).addScaledVector(pv, h);

    const place = (holder, from, toP) => {
      const v = new THREE.Vector3().subVectors(toP, from);
      const len = v.length();
      holder.position.copy(from);
      holder.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), v.divideScalar(len || 1));
      holder.scale.set(1, len, 1);
    };
    place(A.upper, S, E);
    place(A.fore, E, target);
    A.shoulder.position.copy(S);
    A.elbow.position.copy(E);
    A.wrist.position.copy(target);
  }
}

Avatar.proto = null;
Avatar.instances = [];

// Удобные константы для игры
export const AVATAR_DIMS = { UPPER, FORE, SEG, SEG_LEN, REACH: UPPER + FORE };
