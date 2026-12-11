// Скин обезьяны (GLB): кости ведутся от позы Avatar (голова, торс, IK рук, кисти, пальцы).
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone as skClone } from 'three/addons/utils/SkeletonUtils.js';
import { MONKEY_GLB_BASE64 } from './monkey_glb.js';

export const MONKEY_SCALE = 0.68;      // общий масштаб модели (в модели рука ~1 м, у нас 0.6)
const PELVIS = 0.40;                    // насколько ниже шеи таз
const FING = { thumb: ['Thumb1', 'Thumb2'], index: ['Pointer1', 'Pointer2', 'Pointer3'], middle: ['Ring1', 'Ring2', 'Ring3'] };
const FING_MAX = { thumb: [0.7, 0.9], index: [1.1, 1.3, 0.9], middle: [1.1, 1.3, 0.9] };

let protoPromise = null;
export function loadMonkeyProto() {
  if (!protoPromise) {
    protoPromise = (async () => {
      try {
        const bin = atob(MONKEY_GLB_BASE64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const gltf = await new GLTFLoader().parseAsync(bytes.buffer, '');
        return gltf.scene;
      } catch (e) { console.warn('GLB обезьяны не загрузился, остаются примитивы', e); return null; }
    })();
  }
  return protoPromise;
}

export class MonkeySkin {
  constructor(THREE, proto) {
    this.THREE = THREE;
    this.holder = new THREE.Group();
    this.model = skClone(proto);
    this.holder.add(this.model);
    this.holder.updateMatrixWorld(true);
    this.bones = {};
    this.model.traverse((o) => {
      if (o.isBone) this.bones[o.name.replace(/\./g, '').replace(/_\d+$/, '')] = o;
      if (o.isSkinnedMesh) o.frustumCulled = false;
    });
    const B = this.bones;
    const need = ['Torso', 'Neck', 'Head', 'ShoulderL', 'UpperArmL', 'LowerArmL', 'HandL', 'ShoulderR', 'UpperArmR', 'LowerArmR', 'HandR'];
    for (const n of need) if (!B[n]) throw new Error('нет кости ' + n);
    // покой: мировые кватернионы/позиции/направления
    this.rest = new Map();
    const q = new THREE.Quaternion(), p = new THREE.Vector3(), sc = new THREE.Vector3();
    for (const b of Object.values(B)) {
      b.matrixWorld.decompose(p, q, sc);
      const child = b.children.find((c) => c.isBone);
      const dir = new THREE.Vector3(0, 1, 0);
      if (child) { child.getWorldPosition(dir); dir.sub(p).normalize(); }
      else dir.set(0, 1, 0).applyQuaternion(q);
      this.rest.set(b, { q: q.clone(), p: p.clone(), dir, lq: b.quaternion.clone(), lp: b.position.clone() });
    }
    this.rootQ = new THREE.Quaternion();
    B.Torso.parent.getWorldQuaternion(this.rootQ);
    // оси сгиба пальцев (в локальной системе кости): к ладони = вниз в покое
    this.fing = [0, 1].map((h) => {
      const side = h === 0 ? 'L' : 'R', out = {};
      for (const [k, names] of Object.entries(FING)) {
        out[k] = names.map((nm) => {
          const bone = Object.values(B).find((b) => b.name.replace(/\./g, '').startsWith(nm + side + '_'));
          if (!bone) return null;
          const r = this.rest.get(bone) || (() => {
            bone.matrixWorld.decompose(p, q, sc);
            const ch = bone.children.find((c) => c.isBone), dir = new THREE.Vector3(0, 1, 0);
            if (ch) { ch.getWorldPosition(dir); dir.sub(p).normalize(); }
            return { q: q.clone(), dir, lq: bone.quaternion.clone() };
          })();
          const axisW = new THREE.Vector3().crossVectors(r.dir, new THREE.Vector3(0, -1, 0));
          if (axisW.lengthSq() < 1e-6) axisW.set(0, 0, 1);
          axisW.normalize();
          const axis = axisW.applyQuaternion(r.q.clone().invert());
          return { bone, axis, lq: r.lq };
        });
      }
      return out;
    });
    // регистрируем недостающие записи покоя для пальцев (они не в B)
    this.holder.scale.setScalar(MONKEY_SCALE);
    // отображение модель -> контроллер для кистей
    const mk = (a, b, c) => new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(a, b, c));
    const V = (x, y, z) => new THREE.Vector3(x, y, z);
    this.Mh = [mk(V(0, 0, -1), V(-1, 0, 0), V(0, 1, 0)), mk(V(0, 0, 1), V(1, 0, 0), V(0, 1, 0))];
    this.flip = new THREE.Quaternion().setFromAxisAngle(V(0, 1, 0), Math.PI);
    const eyeL = B.EyeL ? B.EyeL.getWorldPosition(new THREE.Vector3()) : V(0.05, 0.64, 0.11);
    const eyeR = B.EyeR ? B.EyeR.getWorldPosition(new THREE.Vector3()) : V(-0.05, 0.64, 0.11);
    this.eyeOff = eyeL.add(eyeR).multiplyScalar(0.5).sub(this.rest.get(B.Head).p);   // глаза относительно кости головы (модельное пространство)
    this.wq = new Map(); this.wp = new Map();
    this.headVis = true; this.armVis = [true, true];
    this._t = { a: new THREE.Vector3(), b: new THREE.Vector3(), c: new THREE.Quaternion(), d: new THREE.Quaternion(), e: new THREE.Quaternion(), f: new THREE.Vector3() };
  }

  setHeadVisible(v) { this.headVis = v; this.bones.Head.scale.setScalar(v ? 1 : 0.001); }
  setArmVisible(h, v) { this.armVis[h] = v; this.bones[h === 0 ? 'ShoulderL' : 'ShoulderR'].scale.setScalar(v ? 1 : 0.001); }

  // ставит кость в мировую позу (мировые позиции делим на масштаб при переводе в локаль)
  _place(bone, pos, quat, parent) {
    const t = this._t, THREE = this.THREE;
    const pq = parent ? this.wq.get(parent) : this.rootQ, pp = parent ? this.wp.get(parent) : null;
    this.wq.set(bone, quat); this.wp.set(bone, pos);
    t.c.copy(pq).invert();
    t.a.copy(pos); if (pp) t.a.sub(pp);
    bone.position.copy(t.a.applyQuaternion(t.c)).divideScalar(MONKEY_SCALE);
    bone.quaternion.copy(t.c).multiply(quat);
    bone.scale.setScalar(1);
  }

  // повернуть кость покоя так, чтобы её ось смотрела на to
  _aim(bone, base, from, to) {
    const t = this._t, r = this.rest.get(bone);
    t.a.copy(r.dir).applyQuaternion(base.r);                 // направление покоя в текущей системе
    t.b.subVectors(to, from);
    if (t.b.lengthSq() < 1e-8) t.b.copy(t.a); else t.b.normalize();
    t.d.setFromUnitVectors(t.a, t.b);
    return t.d.clone().multiply(base.r.clone().multiply(r.q));
  }

  // av: Avatar
  update(av) {
    const THREE = this.THREE, B = this.bones, t = this._t, rest = this.rest;
    this.wq.clear(); this.wp.clear();
    const seg0 = av.segs[0], segN = av.segs[av.segs.length - 1];
    const q0 = seg0.quaternion.clone().multiply(this.flip);       // модель -> аватар для груди
    const qN = segN.quaternion.clone().multiply(this.flip);
    const up0 = new THREE.Vector3(0, 1, 0).applyQuaternion(seg0.quaternion);
    const neck = seg0.position.clone();
    const pelvis = neck.clone().addScaledVector(up0, -PELVIS);
    const upN = new THREE.Vector3(0, 1, 0).applyQuaternion(segN.quaternion);

    // таз-торс
    const tq = qN.clone().multiply(rest.get(B.Torso).q);
    this._place(B.Torso, pelvis, tq, null);
    // шея
    this._place(B.Neck, neck, q0.clone().multiply(rest.get(B.Neck).q), B.Torso);
    // голова: глаза в точке камеры
    const hq = av.head.quaternion.clone().multiply(this.flip);
    const hp = av.head.position.clone().addScaledVector(new THREE.Vector3().copy(this.eyeOff).applyQuaternion(hq), -MONKEY_SCALE);
    this._place(B.Head, hp, hq.clone().multiply(rest.get(B.Head).q), B.Neck);
    B.Head.scale.setScalar(this.headVis ? 1 : 0.001);

    // руки
    for (let h = 0; h < 2; h++) {
      const A = av.arms[h], s = h === 0 ? 'L' : 'R';
      const sh = B['Shoulder' + s], ua = B['UpperArm' + s], la = B['LowerArm' + s], hd = B['Hand' + s];
      const base = { r: q0 };
      const chest = neck.clone().addScaledVector(up0, -0.02);
      const shQ = this._aim(sh, base, chest, A.shoulderPos);
      this._place(sh, chest, shQ, B.Torso);
      const uaQ = this._aim(ua, base, A.shoulderPos, A.elbowPos);
      this._place(ua, A.shoulderPos.clone(), uaQ, sh);
      const laQ = this._aim(la, base, A.elbowPos, A.wrist.position);
      this._place(la, A.elbowPos.clone(), laQ, ua);
      const hq2 = A.hand.root.quaternion.clone().multiply(A.hand.model.quaternion).multiply(this.Mh[h]).multiply(rest.get(hd).q);
      this._place(hd, A.wrist.position.clone(), hq2, la);
      const sc = this.armVis[h] ? 1 : 0.001;
      sh.scale.setScalar(sc);
      // пальцы
      const cu = A.hand.curl || [0, 0, 0];
      const F = this.fing[h], ks = ['thumb', 'index', 'middle'];
      for (let k = 0; k < 3; k++) {
        const list = F[ks[k]], mx = FING_MAX[ks[k]];
        for (let i = 0; i < list.length; i++) {
          const f = list[i]; if (!f) continue;
          f.bone.quaternion.copy(f.lq).multiply(t.e.setFromAxisAngle(f.axis, cu[k] * mx[i]));
        }
      }
    }
    // на случай невидимой руки позиции дочерних всё равно заданы - но коллапс от scale идёт через Shoulder
    this.holder.updateMatrixWorld(true);
  }

  dispose() { this.holder.removeFromParent(); }
}
