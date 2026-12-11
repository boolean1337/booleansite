import * as THREE from 'three';
import { Store, playSound, setMapSounds, buildBlock, buildButton, buildGuiPanel, getTexture } from './common.js';
import { World } from './world.js';
import { Avatar, buildArmPiece, buildHeadPiece } from './avatar.js';
import { loadMonkeyProto } from './monkey.js';
import { Mine } from './mine.js';
import { Rag, RAG_DEFAULTS, HM } from './ragdoll.js';
import { createGameplay } from './gameplay.js';

/* ================================================================== */
/* Настройки (можно крутить)                                          */
/* ================================================================== */
const CFG = {
  ...RAG_DEFAULTS, tear: true,   // пороги разрыва, жёсткость, тягучесть (см. ragdoll.js)
  HAND_R: 0.045,        // радиус сферы-ладони
  HEAD_R: 0.11,
  GRAVITY: 9.8,
  MAX_SPEED: 18,
  DRAG: 0.12,           // сопротивление воздуха в полёте
  LAUNCH_MULT: 1.3,
  PUSH_HISTORY: 8,
  PUSH_LIMIT: 0.4,
  PUSH_MAX_SPEED: 13,
  HAND_REACH: 1.25,
  UNSTICK: 1.0,         // как далеко рука может уйти от якоря, пока не отпустит (Unity: unStickDistance)
  VR: { drop: 0.55, bodyR: 0.12, eye: 1.6 },       // тело под головой
  DESK: { drop: 1.05, bodyR: 0.2, eye: 1.7 },
  MAX_DUMMIES: 8,
  MAX_PIECES: 24,
};

/* ================================================================== */
/* Рендер, сцена, риг                                                  */
/* ================================================================== */
const canvas = document.getElementById('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local-floor');

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(75, innerWidth / innerHeight, 0.03, 600);
const rig = new THREE.Group();
rig.add(camera);
scene.add(rig);

const mapRoot = new THREE.Group();
scene.add(mapRoot);
const dynRoot = new THREE.Group();   // манекены и оторванные части
scene.add(dynRoot);

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

/* ================================================================== */
/* Состояние                                                           */
/* ================================================================== */
const world = new World();
const P = new THREE.Vector3();       // позиция рига (начало координат комнаты)
const V = new THREE.Vector3();       // скорость игрока
let inXR = false;
let needSpawn = true;
let spawnName = null;
let currentMap = null;
let spawns = [], dummySpawns = [];
let buttons = [], guis = [];
const nodeById = new Map();
const byName = new Map();            // имя -> [{kind,o,node}]
const dummies = [], pieces = [];
let skyMesh = null, lights = [];
let hadContact = false;
let playerScale = 1;
const headWorld = new THREE.Vector3();
let gp = null;       // геймплей (предметы, шахта, меню)
const pushHistory = Array.from({ length: CFG.PUSH_HISTORY }, () => new THREE.Vector3());
const pushAverage = new THREE.Vector3();
let pushIndex = 0;
let comboT = 0;
const hudMap = document.getElementById('hudMap');

const hands = [0, 1].map(() => ({
  tracked: false, local: new THREE.Vector3(), quat: new THREE.Quaternion(),
  world: new THREE.Vector3(), prevWorld: new THREE.Vector3(), vel: new THREE.Vector3(),
  last: null, contact: false, surface: 'normal', normal: new THREE.Vector3(0, 1, 0),
  curl: [0, 0, 0], squeeze: 0, trigger: 0, btnA: false, btnB: false, item: null, severedT: 0, fist: false, stick: false, source: null, grab: null, prevLocal: new THREE.Vector3(), hasPrev: false,
}));

const avatar = new Avatar(THREE, { fur: '#8b9099', skin: '#d9a2a8' });
avatar.setHeadVisible(false);
scene.add(avatar.root);
loadMonkeyProto().then((p) => { if (p) Avatar.installSkin(p); });

/* ================================================================== */
/* Ввод                                                                */
/* ================================================================== */
const grips = [0, 1].map((i) => {
  const g = renderer.xr.getControllerGrip(i);
  g.addEventListener('connected', (e) => { g.userData.source = e.data; });
  g.addEventListener('disconnected', () => { g.userData.source = null; });
  rig.add(g);
  return g;
});

const controllers = [0, 1].map((i) => {
  const c = renderer.xr.getController(i);
  c.addEventListener('connected', (e) => { c.userData.hand = e.data.handedness === 'left' ? 0 : e.data.handedness === 'right' ? 1 : i; });
  rig.add(c);
  return c;
});
const _ao = new THREE.Vector3(), _aq = new THREE.Quaternion(), _as = new THREE.Vector3();
// Луч прицела руки h: origin и dir (Vector3)
function aimRay(h, origin, dir) {
  if (inXR) {
    const c = controllers.find((x) => x.userData.hand === h);
    if (c) {
      c.updateWorldMatrix(true, false);
      c.matrixWorld.decompose(origin, _aq, _as);
      dir.set(0, 0, -1).applyQuaternion(_aq);
      return true;
    }
    return false;
  }
  origin.set(P.x + camera.position.x * playerScale, P.y + camera.position.y * playerScale, P.z + camera.position.z * playerScale);
  dir.set(0, 0, -1).applyQuaternion(camera.quaternion);
  return true;
}

const keys = {};
const mouse = { yaw: 0, pitch: 0, lmb: false, rmb: false, locked: false };
addEventListener('keydown', (e) => { keys[e.code] = true; if (e.code === 'KeyL' && !e.repeat) loadLobby(); });
addEventListener('keyup', (e) => { keys[e.code] = false; });
canvas.addEventListener('mousedown', (e) => {
  if (inXR) return;
  if (!mouse.locked) { canvas.requestPointerLock && canvas.requestPointerLock(); return; }
  if (e.button === 0) mouse.lmb = true;
  if (e.button === 2) mouse.rmb = true;
});
addEventListener('mouseup', (e) => { if (e.button === 0) mouse.lmb = false; if (e.button === 2) mouse.rmb = false; });
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
document.addEventListener('pointerlockchange', () => { mouse.locked = document.pointerLockElement === canvas; });
addEventListener('mousemove', (e) => {
  if (!mouse.locked || inXR) return;
  mouse.yaw -= e.movementX * 0.0022;
  mouse.pitch = Math.max(-1.5, Math.min(1.5, mouse.pitch - e.movementY * 0.0022));
});

const _q = new THREE.Quaternion(), _e = new THREE.Euler(), _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3();
let deskPoke = [0, 0];

function readInput(dt) {
  if (inXR) {
    for (const H of hands) { H.tracked = false; H.fist = false; H.trigger = 0; H.btnA = false; H.btnB = false; }
    for (let i = 0; i < 2; i++) {
      const g = grips[i], src = g.userData.source;
      if (!src || !src.gamepad) continue;
      const h = src.handedness === 'left' ? 0 : src.handedness === 'right' ? 1 : i;
      const H = hands[h];
      H.source = src;
      H.tracked = g.visible;
      if (!g.visible) continue;
      H.local.copy(g.position).multiplyScalar(playerScale);
      H.quat.copy(g.quaternion);
      const b = src.gamepad.buttons;
      const val = (k) => (b[k] ? (b[k].pressed ? Math.max(b[k].value, 1) : b[k].value) : 0);
      const touched = (k) => (b[k] && b[k].touched ? 0.55 : 0);
      const trig = Math.max(val(0), touched(0) * 0.5);
      const sq = val(1);
      H.trigger = trig;
      H.fist = sq > 0.72 && trig > 0.72;
      const thumb = Math.max(val(3), val(4), val(5), touched(3), touched(4), touched(5), H.fist ? 1 : 0);
      const k = Math.min(1, dt * 22);
      H.curl[0] += (thumb - H.curl[0]) * k;
      H.curl[1] += (trig - H.curl[1]) * k;
      H.curl[2] += (sq - H.curl[2]) * k;
      H.squeeze = sq;
      H.btnA = !!(b[4] && b[4].pressed);
      H.btnB = !!(b[5] && b[5].pressed);
      H.stick = !!(b[3] && b[3].pressed);
    }
  } else {
    // ПК: две руки перед камерой; ЛКМ / ПКМ - тычок вперёд, G - хват
    const grab = keys.KeyG ? 1 : 0;
    deskPoke[1] += ((mouse.lmb ? 1 : 0) - deskPoke[1]) * Math.min(1, dt * 14);
    deskPoke[0] += (((mouse.rmb || keys.KeyE) ? 1 : 0) - deskPoke[0]) * Math.min(1, dt * 14);
    _e.set(mouse.pitch, mouse.yaw, 0, 'YXZ');
    _q.setFromEuler(_e);
    for (let h = 0; h < 2; h++) {
      const H = hands[h], s = h === 0 ? -1 : 1, p = deskPoke[h];
      H.tracked = true;
      H.trigger = p;
      H.fist = p > 0.65 && grab > 0.65;
      _v.set(s * 0.26 * (1 - p), -0.3 * (1 - p), -0.5 - 0.55 * p).applyQuaternion(_q);
      H.local.copy(camera.position).add(_v).multiplyScalar(playerScale);
      H.quat.copy(_q);
      const c = p > 0.3 ? 0.05 : 0.35 + grab * 0.5;
      H.curl[0] += ((H.fist ? 1 : c) - H.curl[0]) * Math.min(1, dt * 16);
      H.curl[1] += ((H.fist ? 1 : c) - H.curl[1]) * Math.min(1, dt * 16);
      H.curl[2] += ((H.fist || grab ? 1 : c) - H.curl[2]) * Math.min(1, dt * 16);
      H.squeeze = grab;
      H.btnA = h === 0 && !!keys.KeyX;
    }
  }
}

function haptic(h, strength = 0.4, ms = 40) {
  const src = hands[h].source;
  try {
    const a = src && src.gamepad && ((src.gamepad.hapticActuators && src.gamepad.hapticActuators[0]) || src.gamepad.vibrationActuator);
    if (!a) return;
    if (a.pulse) a.pulse(strength, ms);
    else if (a.playEffect) a.playEffect('dual-rumble', { duration: ms, strongMagnitude: strength, weakMagnitude: strength });
  } catch (e) { /* без вибро */ }
}

/* ================================================================== */
/* Физика игрока                                                       */
/* ================================================================== */
const tmpP = [0, 0, 0];
const _headL = new THREE.Vector3();

function sweepHand(H, target, out, radius) {
  // Двигаем сферу от прошлой позиции к цели шагами, чтобы не пролетать сквозь тонкие блоки.
  const last = H.last;
  const dx = target[0] - last[0], dy = target[1] - last[1], dz = target[2] - last[2];
  const dist = Math.hypot(dx, dy, dz);
  const steps = Math.min(10, Math.max(1, Math.ceil(dist / 0.04)));
  const p = [last[0], last[1], last[2]];
  let hit = false;
  for (let s = 1; s <= steps; s++) {
    p[0] += dx / steps; p[1] += dy / steps; p[2] += dz / steps;
    if (world.resolveSphere(p, radius)) hit = true;
  }
  out[0] = p[0]; out[1] = p[1]; out[2] = p[2];
  return hit;
}

const contactList = [];

// ---- Порт Player.cs из Unity-проекта: рука цепляется за якорь на поверхности, игрок двигается на (якорь - рука) ----
const SLIP = { slippery: 0.9 };
const _cr = { end: [0, 0, 0], n: [0, 1, 0], surface: 'normal', slip: 0 };
const _hit1 = { end: [0, 0, 0], n: [0, 1, 0], surface: 'normal' };
const _hit2 = { end: [0, 0, 0], n: [0, 1, 0], surface: 'normal' };
const PREC = 0.995;
// сфера from -> from+move: ближайшее касание (центр сферы в точке касания)
function castSphere(from, r, move, res) {
  const len = Math.hypot(move[0], move[1], move[2]);
  const steps = Math.min(14, Math.max(1, Math.ceil(len / 0.03)));
  for (let k = 1; k <= steps; k++) {
    const q = [from[0] + move[0] * k / steps, from[1] + move[1] * k / steps, from[2] + move[2] * k / steps];
    if (world.resolveSphere(q, r)) {
      res.end[0] = q[0]; res.end[1] = q[1]; res.end[2] = q[2];
      const n = world.lastNormal; res.n[0] = n[0]; res.n[1] = n[1]; res.n[2] = n[2];
      res.surface = (world.lastCollider && world.lastCollider.surface) || 'normal';
      return true;
    }
  }
  return false;
}
// IterativeCollisionSphereCast: касание, затем небольшое скольжение вдоль поверхности
function iterCast(start, r, move, single, out) {
  if (castSphere(start, r * PREC, move, _hit1)) {
    const first = _hit1.end.slice(), n = _hit1.n.slice(), surf = _hit1.surface;
    const slip = SLIP[surf] || 0;
    const slide = SLIP[surf] !== undefined ? slip : single ? 0.001 : 0.03;
    const tx = start[0] + move[0] - first[0], ty = start[1] + move[1] - first[1], tz = start[2] + move[2] - first[2];
    const d = tx * n[0] + ty * n[1] + tz * n[2];
    const sm = [(tx - n[0] * d) * slide, (ty - n[1] * d) * slide, (tz - n[2] * d) * slide];
    let end = first;
    if (castSphere(first, r, sm, _hit2)) end = _hit2.end.slice();
    else {
      const slid = [first[0] + sm[0], first[1] + sm[1], first[2] + sm[2]];
      if (castSphere(slid, r, [start[0] + move[0] - slid[0], start[1] + move[1] - slid[1], start[2] + move[2] - slid[2]], _hit2)) end = _hit2.end.slice();
    }
    out.end[0] = end[0]; out.end[1] = end[1]; out.end[2] = end[2];
    out.n[0] = n[0]; out.n[1] = n[1]; out.n[2] = n[2]; out.surface = surf; out.slip = slip;
    return true;
  }
  // уже касаемся (запас ~0.34 r): якорь остаётся на месте
  const len = Math.hypot(move[0], move[1], move[2]) || 1e-6;
  const c = [start[0] + move[0] / len * (0.34 * r + len), start[1] + move[1] / len * (0.34 * r + len), start[2] + move[2] / len * (0.34 * r + len)];
  if (world.resolveSphere(c, r * 0.66)) {
    const n = world.lastNormal;
    out.end[0] = start[0]; out.end[1] = start[1]; out.end[2] = start[2];
    out.n[0] = n[0]; out.n[1] = n[1]; out.n[2] = n[2];
    out.surface = (world.lastCollider && world.lastCollider.surface) || 'normal'; out.slip = SLIP[out.surface] || 0;
    return true;
  }
  return false;
}
// Touch(): при полном хвате скорость обнуляется, при скольжении гасится вдоль нормали
function touchMove(m, slip, n) {
  if (slip <= 0) { V.set(0, 0, 0); return m; }
  const vn = V.x * n[0] + V.y * n[1] + V.z * n[2];
  V.set((V.x - n[0] * vn) * slip, (V.y - n[1] * vn) * slip, (V.z - n[2] * vn) * slip);
  const into = m[0] * n[0] + m[1] * n[1] + m[2] * n[2];
  const keep = into <= 0 ? into * (1 - slip) : into;
  return [n[0] * keep + (m[0] - n[0] * into) * (1 - slip), n[1] * keep + (m[1] - n[1] * into) * (1 - slip), n[2] * keep + (m[2] - n[2] * into) * (1 - slip)];
}

function handsPhysics(dt, headL, S) {
  const grav = -2 * CFG.GRAVITY * dt * dt * Math.min(S, 1);
  const groups = [[], []];
  for (let h = 0; h < 2; h++) {
    const H = hands[h];
    H.supporting = false;
    if (!H.tracked) { H.contact = false; H.touching = false; H.last = null; H.hasPrev = false; if (H.probes) H.probes.length = 0; continue; }
    H.rad = CFG.HAND_R;
    groups[h].push(H);
    const ex = H.extra || [];
    H.probes = H.probes || [];
    while (H.probes.length > ex.length) H.probes.pop();
    for (let i = 0; i < ex.length; i++) {
      let pr = H.probes[i];
      if (!pr) pr = H.probes[i] = { local: new THREE.Vector3(), last: null, contact: false, touching: false, normal: new THREE.Vector3(0, 1, 0), surface: 'normal' };
      pr.local.set(H.local.x + ex[i][0], H.local.y + ex[i][1], H.local.z + ex[i][2]);
      pr.rad = ex[i][3];
      groups[h].push(pr);
    }
  }
  const mv = [[0, 0, 0], [0, 0, 0]], cnt = [0, 0], hitA = [false, false], was = [false, false];
  for (let h = 0; h < 2; h++) {
    for (const pr of groups[h]) {
      const now = [P.x + pr.local.x, P.y + pr.local.y, P.z + pr.local.z];
      if (!pr.last) pr.last = now.slice();
      pr.now = now;
      if (pr.touching) was[h] = true;
      const r = pr.rad * S;
      pr.hitA = false;
      if (iterCast(pr.last, r, [now[0] - pr.last[0], now[1] - pr.last[1] + grav, now[2] - pr.last[2]], true, _cr)) {
        const m = pr.touching ? [pr.last[0] - now[0], pr.last[1] - now[1], pr.last[2] - now[2]] : [_cr.end[0] - now[0], _cr.end[1] - now[1], _cr.end[2] - now[2]];
        if (!pr.touching && S_time - (hands[h].hapT || -9) > 0.15) { haptic(h, 0.35, 30); hands[h].hapT = S_time; }
        pr.normal.set(_cr.n[0], _cr.n[1], _cr.n[2]); pr.surface = _cr.surface;
        const t = touchMove(m, _cr.slip, _cr.n);
        mv[h][0] += t[0]; mv[h][1] += t[1]; mv[h][2] += t[2]; cnt[h]++;
        pr.hitA = hitA[h] = true;
      }
    }
  }
  const both = (hitA[0] || was[0]) && (hitA[1] || was[1]);
  const rb = [0, 0, 0];
  for (let h = 0; h < 2; h++) if (cnt[h]) for (let k = 0; k < 3; k++) rb[k] += mv[h][k] / cnt[h];
  if (both) { rb[0] *= 0.5; rb[1] *= 0.5; rb[2] *= 0.5; }
  P.x += rb[0]; P.y += rb[1]; P.z += rb[2];
  let any = false;
  const head = [P.x + headL.x, P.y + headL.y, P.z + headL.z];
  for (let h = 0; h < 2; h++) {
    for (const pr of groups[h]) {
      const now = [pr.now[0] + rb[0], pr.now[1] + rb[1], pr.now[2] + rb[2]];
      const r = pr.rad * S;
      let touching;
      if (iterCast(pr.last, r, [now[0] - pr.last[0], now[1] - pr.last[1], now[2] - pr.last[2]], !both, _cr)) {
        pr.last = _cr.end.slice();
        pr.normal.set(_cr.n[0], _cr.n[1], _cr.n[2]); pr.surface = _cr.surface;
        touching = true;
      } else { pr.last = now; touching = pr.hitA; }
      // слишком далеко от якоря: отпускаем, если между головой и рукой ничего нет
      if (touching) {
        const dx = now[0] - pr.last[0], dy = now[1] - pr.last[1], dz = now[2] - pr.last[2];
        if (Math.hypot(dx, dy, dz) > CFG.UNSTICK * S) {
          const hx = now[0] - head[0], hy = now[1] - head[1], hz = now[2] - head[2], hl = Math.hypot(hx, hy, hz) || 1;
          if (!world.raycast(head[0], head[1], head[2], hx / hl, hy / hl, hz / hl, hl)) { pr.last = now; touching = false; }
        }
      }
      pr.touching = touching; pr.contact = touching;
      if (touching) { contactList.push(pr); any = true; }
    }
    const H = hands[h];
    if (H.tracked) { H.touching = groups[h].some((p) => p.touching); H.contact = H.touching; }
  }
  return any;
}

let S_time = 0;
const _eul = new THREE.Euler();
function physics(dt) {
  S_time += dt;
  const prof = inXR ? CFG.VR : CFG.DESK;
  const headL = _headL.copy(camera.position).multiplyScalar(playerScale);
  const S = playerScale;

  if (needSpawn) applySpawn();

  let anyContact = false;
  const beforeHands = P.clone();

  contactList.length = 0;
  if (inXR) anyContact = handsPhysics(dt, headL, S);

  const sample = _v2.set(P.x - beforeHands.x, P.y - beforeHands.y, P.z - beforeHands.z).divideScalar(Math.max(dt, 1e-4));
  const previous = pushHistory[pushIndex];
  pushAverage.addScaledVector(sample, 1 / CFG.PUSH_HISTORY).addScaledVector(previous, -1 / CFG.PUSH_HISTORY);
  previous.copy(sample);
  pushIndex = (pushIndex + 1) % CFG.PUSH_HISTORY;

  if (anyContact) {
    for (const c of contactList) {
      const into = V.dot(c.normal);
      if (into < 0) V.addScaledVector(c.normal, -into);
    }
    const gripped = contactList.some((c) => c.surface !== 'slippery');
    if (gripped && pushAverage.length() > CFG.PUSH_LIMIT) {
      _v3.copy(pushAverage).multiplyScalar(CFG.LAUNCH_MULT);
      if (contactList.some((c) => c.surface === 'bouncy')) _v3.multiplyScalar(1.25);
      V.lerp(_v3, 0.85);
      if (V.length() > CFG.PUSH_MAX_SPEED) V.setLength(CFG.PUSH_MAX_SPEED);
    }
  } else {
    if (hadContact && V.length() < 0.08) V.set(0, 0, 0);
    if (hadContact && pushAverage.length() > CFG.PUSH_LIMIT) {
      _v3.copy(pushAverage).multiplyScalar(CFG.LAUNCH_MULT);
      V.lerp(_v3, 0.45);
      if (V.length() > CFG.PUSH_MAX_SPEED) V.setLength(CFG.PUSH_MAX_SPEED);
    }
    if (!(gp && gp.flying())) V.y -= CFG.GRAVITY * dt;
    V.multiplyScalar(1 - Math.min(1, CFG.DRAG * dt));
    if (V.length() > CFG.MAX_SPEED) V.setLength(CFG.MAX_SPEED);
    P.addScaledVector(V, dt);
  }
  hadContact = anyContact;

  // ПК: ходьба
  let grounded = false;
  if (!inXR) {
    const fx = -Math.sin(mouse.yaw), fz = -Math.cos(mouse.yaw);
    const rx = Math.cos(mouse.yaw), rz = -Math.sin(mouse.yaw);
    let mx = 0, mz = 0;
    if (keys.KeyW) { mx += fx; mz += fz; }
    if (keys.KeyS) { mx -= fx; mz -= fz; }
    if (keys.KeyD) { mx += rx; mz += rz; }
    if (keys.KeyA) { mx -= rx; mz -= rz; }
    const l = Math.hypot(mx, mz) || 1;
    const sp = keys.ShiftLeft ? 7 : 4.2;
    const k = Math.min(1, dt * (hadGround ? 12 : 2.5));
    V.x += (mx / l * sp * (mx || mz ? 1 : 0) - V.x) * k;
    V.z += (mz / l * sp * (mx || mz ? 1 : 0) - V.z) * k;
    if (keys.Space && hadGround) { V.y = 5.6; hadGround = false; }
  }

  // тело и голова
  const hp = [P.x + headL.x, P.y + headL.y, P.z + headL.z];
  const bp = [hp[0], hp[1] - prof.drop * S, hp[2]];
  const b0 = [bp[0], bp[1], bp[2]], h0 = [hp[0], hp[1], hp[2]];
  let bodyHit = world.resolveSphere(bp, prof.bodyR * S);
  const bn = world.lastNormal.slice();
  const bs = world.lastCollider ? world.lastCollider.surface : 'normal';
  const headHit = world.resolveSphere(hp, CFG.HEAD_R * S);
  const hn = world.lastNormal.slice();
  if (bodyHit || headHit) {
    // смещение тела и головы применяем к ригу
    let sx = 0, sy = 0, sz = 0;
    if (bodyHit) { sx += bp[0] - b0[0]; sy += bp[1] - b0[1]; sz += bp[2] - b0[2]; }
    if (headHit) { sx += hp[0] - h0[0]; sy += hp[1] - h0[1]; sz += hp[2] - h0[2]; }
    P.x += sx; P.y += sy; P.z += sz;
    const hit = (n, surf) => {
      const vn = V.x * n[0] + V.y * n[1] + V.z * n[2];
      if (vn < 0) {
        const rest = surf === 'bouncy' ? 0.92 : 0;
        V.x -= n[0] * vn * (1 + rest); V.y -= n[1] * vn * (1 + rest); V.z -= n[2] * vn * (1 + rest);
      }
      if (n[1] > 0.6 && !anyContact) {
        const f = Math.exp(-(surf === 'slippery' ? 0.4 : 7) * dt);
        V.x *= f; V.z *= f;
      }
    };
    if (bodyHit) { hit(bn, bs); if (bn[1] > 0.5) grounded = true; }
    if (headHit) hit(hn, 'normal');
  }
  hadGround = grounded;

  if (P.y + headL.y < (currentMap ? currentMap.killY ?? -40 : -40)) respawn();

  // итоговые позиции рук
  for (let h = 0; h < 2; h++) {
    const H = hands[h];
    H.prevWorld.copy(H.world);
    tmpP[0] = P.x + H.local.x; tmpP[1] = P.y + H.local.y; tmpP[2] = P.z + H.local.z;
    if (inXR && H.tracked) { world.resolveSphere(tmpP, CFG.HAND_R * S); H.last = tmpP.slice(); }
    H.world.set(tmpP[0], tmpP[1], tmpP[2]);
    if (dt > 0) H.vel.lerp(_v3.copy(H.world).sub(H.prevWorld).divideScalar(dt), 0.5);
  }

  rig.position.copy(P);
  rig.scale.setScalar(S);
}
let hadGround = false;

function respawn(name) { needSpawn = true; spawnName = name || null; }

function applySpawn() {
  needSpawn = false;
  let list = spawns;
  if (spawnName) { const f = spawns.filter((s) => s.name === spawnName); if (f.length) list = f; }
  const s = list.length ? list[Math.floor(Math.random() * list.length)] : { pos: [0, 0.05, 0], rot: [0, 0, 0] };
  const hl = (camera.position.lengthSq() > 0.01 ? _v.copy(camera.position) : _v.set(0, (inXR ? CFG.VR : CFG.DESK).eye, 0)).multiplyScalar(playerScale);
  P.set(s.pos[0] - hl.x, s.pos[1] + 1.1 - hl.y, s.pos[2] - hl.z);
  V.set(0, 0, 0);
  if (!inXR) { mouse.yaw = (s.rot[1] || 0) * Math.PI / 180; mouse.pitch = 0; }
  hands.forEach((H) => { H.last = null; H.hasPrev = false; H.contact = false; H.touching = false; H.extra = null; H.probes = []; });
  pushHistory.forEach((v) => v.set(0, 0, 0));
  pushAverage.set(0, 0, 0);
  pushIndex = 0;
  hadContact = false;
}

/* ================================================================== */
/* Манекены и оторванные части                                         */
/* ================================================================== */
const DUMMY_COLORS = { fur: '#a2907c', skin: '#c99c90' };
const spineBoneGeometry = new THREE.CylinderGeometry(0.016, 0.016, 1, 6, 1);
const spineBoneMaterial = new THREE.MeshBasicMaterial({ color: 0x9a8b7b });
const ragdollAxis = new THREE.Vector3(0, 1, 0);

function constrainArmJoint(point, anchor, minLength, maxLength) {
  const dx = point.x - anchor.x, dy = point.y - anchor.y, dz = point.z - anchor.z;
  const distance = Math.hypot(dx, dy, dz);
  if (distance < 1e-6) {
    point.set(anchor.x, anchor.y + minLength, anchor.z);
    return;
  }
  const length = distance < minLength ? minLength : distance > maxLength ? maxLength : distance;
  if (length !== distance) point.set(anchor.x + dx * length / distance, anchor.y + dy * length / distance, anchor.z + dz * length / distance);
}
const bloodDrops = [];
const bloodCapacity = 128;
const bloodCloud = new THREE.InstancedMesh(
  new THREE.SphereGeometry(0.01, 6, 5),
  new THREE.MeshBasicMaterial({ color: 0x7d1b20 }),
  bloodCapacity,
);
bloodCloud.count = 0;
bloodCloud.frustumCulled = false;
bloodCloud.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
dynRoot.add(bloodCloud);
const bloodMatrix = new THREE.Matrix4();
const bloodRotation = new THREE.Quaternion();
const bloodScale = new THREE.Vector3();

// ---- пятна крови на поверхностях (перенесено из Sandbox Monkeys) ----
const DECAL_CAP = 420;
const decalMesh = new THREE.InstancedMesh(
  new THREE.CircleGeometry(1, 10),
  new THREE.MeshBasicMaterial({ color: 0x5c1418, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, depthWrite: false, transparent: true, opacity: 0.92, side: THREE.DoubleSide }),
  DECAL_CAP,
);
decalMesh.count = 0; decalMesh.frustumCulled = false;
decalMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
dynRoot.add(decalMesh);
let decalIndex = 0;
const decalQ = new THREE.Quaternion(), decalV = new THREE.Vector3(), decalN = new THREE.Vector3(), decalS = new THREE.Vector3(), decalM = new THREE.Matrix4(), ZAXIS = new THREE.Vector3(0, 0, 1);
function addDecal(pos, n, r) {
  const i = decalIndex % DECAL_CAP; decalIndex++;
  decalN.set(n[0], n[1], n[2]);
  decalQ.setFromUnitVectors(ZAXIS, decalN);
  const spin = new THREE.Quaternion().setFromAxisAngle(ZAXIS, Math.random() * 6.28);
  decalQ.multiply(spin);
  decalV.copy(pos).addScaledVector(decalN, 0.004 + (i % 7) * 0.0006);
  decalS.set(r, r * (0.7 + Math.random() * 0.3), r);
  decalM.compose(decalV, decalQ, decalS);
  decalMesh.setMatrixAt(i, decalM);
  decalMesh.count = Math.min(DECAL_CAP, decalIndex);
  decalMesh.instanceMatrix.needsUpdate = true;
}

// ---- кровотечение из культей: пульсирует, давление падает ~24 с ----
const bleeders = [];
function addBleeder(get) { bleeders.push({ get, t: 0, acc: 0, seed: Math.random() * 6.28 }); if (bleeders.length > 12) bleeders.shift(); }
const bleedPos = new THREE.Vector3(), bleedDir = new THREE.Vector3();
function updateBleeders(dt) {
  for (let i = bleeders.length - 1; i >= 0; i--) {
    const b = bleeders[i];
    b.t += dt;
    if (b.t > 24 || !b.get(bleedPos, bleedDir)) { bleeders.splice(i, 1); continue; }
    const pres = Math.exp(-b.t / 9);
    const rate = (14 + 55 * pres) * (0.5 + 0.5 * Math.sin(b.t * 7 + b.seed)) * (0.4 + 0.6 * pres);
    b.acc += rate * dt;
    while (b.acc >= 1) {
      b.acc -= 1;
      if (bloodDrops.length >= bloodCapacity) bloodDrops.shift();
      const speed = (1 + 4 * pres) * (0.5 + Math.random());
      const vel = bleedDir.clone().add(new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(1.1)).normalize().multiplyScalar(speed);
      bloodDrops.push({ pos: bleedPos.clone(), vel, life: 1.2 + Math.random() * 0.8, size: 0.9 + Math.random() * 0.9 });
    }
  }
}

function spawnBloodBurst(at, direction, count) {
  const dir = direction.lengthSq() > 1e-5 ? direction.clone().normalize() : new THREE.Vector3(0, 1, 0);
  for (let i = 0; i < count; i++) {
    if (bloodDrops.length >= bloodCapacity) bloodDrops.shift();
    const spread = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.25, Math.random() - 0.5);
    if (spread.lengthSq() < 1e-5) spread.set(0, 1, 0);
    spread.normalize().multiplyScalar(0.5 + Math.random() * 1.8);
    const velocity = dir.clone().multiplyScalar(1.2 + Math.random() * 4.2).add(spread);
    bloodDrops.push({
      pos: at.clone().addScaledVector(spread, 0.012),
      vel: velocity,
      life: 0.8 + Math.random() * 0.9,
      size: 0.9 + Math.random() * 0.9,
    });
  }
}

function updateBlood(dt) {
  for (let i = bloodDrops.length - 1; i >= 0; i--) {
    const drop = bloodDrops[i];
    drop.life -= dt;
    drop.vel.y -= CFG.GRAVITY * 1.2 * dt;
    drop.pos.addScaledVector(drop.vel, dt);
    const p = [drop.pos.x, drop.pos.y, drop.pos.z];
    if (world.resolveSphere(p, 0.007, 1)) {
      drop.pos.set(p[0], p[1], p[2]);
      const n = world.lastNormal;
      const vn = drop.vel.x * n[0] + drop.vel.y * n[1] + drop.vel.z * n[2];
      if (vn < 0) {
        drop.vel.x -= n[0] * vn * 1.25;
        drop.vel.y -= n[1] * vn * 1.25;
        drop.vel.z -= n[2] * vn * 1.25;
      }
      if (Math.random() < 0.7) addDecal(drop.pos, n, 0.03 + Math.random() * 0.05 * drop.size);
      drop.life = 0;
    }
    if (drop.life <= 0) bloodDrops.splice(i, 1);
  }
  bloodCloud.count = bloodDrops.length;
  for (let i = 0; i < bloodDrops.length; i++) {
    const drop = bloodDrops[i];
    bloodScale.setScalar(drop.size);
    bloodMatrix.compose(drop.pos, bloodRotation, bloodScale);
    bloodCloud.setMatrixAt(i, bloodMatrix);
  }
  bloodCloud.instanceMatrix.needsUpdate = true;
}

class TissueStrand {
  constructor(anchor, piece, offsetA, offsetB, color, maxLength) {
    this.anchor = anchor;
    this.piece = piece;
    this.offsetA = offsetA;
    this.offsetB = offsetB;
    this.maxLength = maxLength;
    this.nodes = Array.from({ length: 9 }, () => new THREE.Vector3());
    this.previous = Array.from({ length: 9 }, () => new THREE.Vector3());
    this.age = 0;
    this.stretchTime = 0;
    this.snapAge = 0;
    this.snapped = false;
    this.done = false;
    const from = anchor().clone().add(offsetA);
    const to = piece.pos.clone().add(offsetB);
    this.restLength = Math.max(0.018, from.distanceTo(to) / 8 * 1.12);
    for (let i = 0; i < 9; i++) {
      const t = i / 8;
      this.nodes[i].lerpVectors(from, to, t);
      this.nodes[i].y -= Math.sin(t * Math.PI) * 0.035;
      this.previous[i].copy(this.nodes[i]);
    }
    this.material = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.95, depthWrite: false });
    this.line = new THREE.InstancedMesh(tissueSegmentGeometry, this.material, 8);
    this.line.frustumCulled = false;
    this.segmentMatrix = new THREE.Matrix4();
    this.segmentRotation = new THREE.Quaternion();
    this.segmentScale = new THREE.Vector3(1, 1, 1);
    this.segmentMiddle = new THREE.Vector3();
    this.segmentDirection = new THREE.Vector3();
    dynRoot.add(this.line);
  }

  update(dt) {
    this.age += dt;
    const from = this.anchor().clone().add(this.offsetA);
    const to = this.piece.pos.clone().add(this.offsetB);
    const span = from.distanceTo(to);
    if (!this.snapped && (span > this.maxLength || (this.age > 3.8 && span > this.restLength * 8))) {
      this.stretchTime += dt;
      if (this.stretchTime > 0.09) { this.snapped = true; this.snapAge = 0; }
    } else if (!this.snapped) {
      this.stretchTime = Math.max(0, this.stretchTime - dt * 2);
    }

    const first = this.snapped ? 0 : 1;
    const last = this.snapped ? 8 : 7;
    for (let i = first; i <= last; i++) {
      const p = this.nodes[i], old = this.previous[i];
      const vx = (p.x - old.x) * Math.exp(-0.9 * dt);
      const vy = (p.y - old.y) * Math.exp(-0.9 * dt);
      const vz = (p.z - old.z) * Math.exp(-0.9 * dt);
      old.copy(p);
      p.x += vx;
      p.y += vy - CFG.GRAVITY * dt * dt * 0.65;
      p.z += vz;
    }

    if (!this.snapped) {
      this.nodes[0].copy(from);
      this.nodes[8].copy(to);
    }
    for (let pass = 0; pass < 6; pass++) {
      if (!this.snapped) {
        this.nodes[0].copy(from);
        this.nodes[8].copy(to);
      }
      for (let i = 0; i < 8; i++) {
        const a = this.nodes[i], b = this.nodes[i + 1];
        const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
        const distance = Math.hypot(dx, dy, dz) || 1e-5;
        const scale = (distance - this.restLength) / distance * 0.4;
        const cx = dx * scale, cy = dy * scale, cz = dz * scale;
        if (!this.snapped && i === 0) {
          b.x -= cx; b.y -= cy; b.z -= cz;
        } else if (!this.snapped && i === 7) {
          a.x += cx; a.y += cy; a.z += cz;
        } else {
          a.x += cx * 0.5; a.y += cy * 0.5; a.z += cz * 0.5;
          b.x -= cx * 0.5; b.y -= cy * 0.5; b.z -= cz * 0.5;
        }
      }
      if (!this.snapped) {
        this.nodes[0].copy(from);
        this.nodes[8].copy(to);
      }
    }

    for (let i = this.snapped ? 0 : 1; i <= (this.snapped ? 8 : 7); i++) {
      const p = [this.nodes[i].x, this.nodes[i].y, this.nodes[i].z];
      if (world.resolveSphere(p, 0.006, 1)) {
        this.nodes[i].set(p[0], p[1], p[2]);
        this.previous[i].lerp(this.nodes[i], 0.65);
      }
    }
    if (!this.snapped) {
      this.nodes[0].copy(from);
      this.nodes[8].copy(to);
    } else {
      this.snapAge += dt;
      this.material.opacity = Math.max(0, 1 - this.snapAge / 1.2);
      if (this.snapAge > 1.2) this.done = true;
    }
    for (let i = 0; i < 8; i++) {
      const start = this.nodes[i], end = this.nodes[i + 1];
      this.segmentDirection.subVectors(end, start);
      const length = this.segmentDirection.length();
      this.segmentMiddle.copy(start).add(end).multiplyScalar(0.5);
      this.segmentRotation.setFromUnitVectors(_up, this.segmentDirection.divideScalar(length || 1));
      this.segmentScale.set(1, length, 1);
      this.segmentMatrix.compose(this.segmentMiddle, this.segmentRotation, this.segmentScale);
      this.line.setMatrixAt(i, this.segmentMatrix);
    }
    this.line.instanceMatrix.needsUpdate = true;
    if (this.age > 16) this.done = true;
  }

  dispose() {
    dynRoot.remove(this.line);
    this.material.dispose();
  }
}

const _up = new THREE.Vector3(0, 1, 0);
const tissueSegmentGeometry = new THREE.CylinderGeometry(0.004, 0.004, 1, 5, 1);

const tearEffects = [];

function createTearEffects(dummy, piece, kind, arm = 0) {
  const anchor = kind === 'head' ? () => dummy.av.neck : () => dummy.av.arms[arm].shoulderPos;
  const from = anchor().clone();
  const direction = piece.pos.clone().sub(from);
  if (direction.lengthSq() < 1e-5) direction.set(0, 1, 0);
  spawnBloodBurst(from, direction, kind === 'head' ? 24 : 16);
  const outward = direction.clone().normalize();
  addBleeder((pos, dir) => { if (dummy.dead) return false; pos.copy(anchor()); dir.copy(outward); return true; });
  addBleeder((pos, dir) => { if (piece.dead || pieces.indexOf(piece) < 0) return false; pos.copy(piece.pos); dir.copy(outward).negate(); return true; });
  const items = [];
  const count = (kind === 'head' ? 7 : 5) + 2;           // последние 2 - красные сосуды
  const colors = [0x642629, 0x9b514b, 0x4c3434];
  for (let i = 0; i < count; i++) {
    const offsetA = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(0.035);
    const offsetB = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(0.025);
    items.push(new TissueStrand(anchor, piece, offsetA, offsetB, i >= count - 2 ? 0x8f1c1c : colors[i % colors.length], kind === 'head' ? 0.95 : 1.1));
  }
  while (tearEffects.length >= 8) {
    const expired = tearEffects.shift();
    expired.forEach((strand) => strand.dispose());
  }
  tearEffects.push(items);
}

function updateTearEffects(dt) {
  for (let i = tearEffects.length - 1; i >= 0; i--) {
    const group = tearEffects[i];
    for (const strand of group) strand.update(dt);
    if (group.every((strand) => strand.done)) {
      group.forEach((strand) => strand.dispose());
      tearEffects.splice(i, 1);
    }
  }
}

function clearTearEffects() {
  for (const group of tearEffects) group.forEach((strand) => strand.dispose());
  tearEffects.length = 0;
  bloodDrops.length = 0;
  bleeders.length = 0; decalIndex = 0; decalMesh.count = 0;
  bloodCloud.count = 0;
}

const _vDown = new THREE.Vector3(0, -0.4, 0), _vFwd = new THREE.Vector3(0, 0, -1), _m4 = new THREE.Matrix4();
const qz90 = (s) => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), s * Math.PI / 2);

const punchMarkMaterial = new THREE.MeshBasicMaterial({ color: 0x493f42, transparent: true, opacity: 0.52, depthWrite: false, side: THREE.DoubleSide });

class Dummy {
  constructor(pos, yaw) {
    this.av = new Avatar(THREE, DUMMY_COLORS);
    dynRoot.add(this.av.root);
    this.pos = pos.clone();
    this.vel = new THREE.Vector3();
    this.yaw = yaw;
    this.bodyQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    this.bodyTurn = new THREE.Quaternion();
    this.angularVelocity = new THREE.Vector3();
    this.ragdoll = false;
    this.rag = null;
    this.velApplied = new THREE.Vector3();
    this.headQ = new THREE.Quaternion();
    this.wasRagdoll = false;
    this.spineReady = false;
    this.spineNodes = Array.from({ length: 10 }, () => new THREE.Vector3());
    this.spinePrev = Array.from({ length: 10 }, () => new THREE.Vector3());
    this.spineMesh = new THREE.InstancedMesh(spineBoneGeometry, spineBoneMaterial, 9);
    this.spineMesh.count = 0;
    this.spineMesh.frustumCulled = false;
    this.spineMatrix = new THREE.Matrix4();
    this.spineRotation = new THREE.Quaternion();
    this.spineScale = new THREE.Vector3(1, 1, 1);
    this.spineMiddle = new THREE.Vector3();
    this.spineDirection = new THREE.Vector3();
    dynRoot.add(this.spineMesh);
    this.hasHead = true;
    this.hasArm = [true, true];
    this.headOffset = new THREE.Vector3();
    this.headPrev = new THREE.Vector3();
    this.headHeld = false;
    this.headTearT = 0;
    this.grounded = false;
    this.downTimer = 0;
    this.punchCooldown = [0, 0];
    this.hitMarks = [];
    this.hs = [0, 1].map(() => ({ cur: pos.clone(), prev: pos.clone(), plant: pos.clone(), from: pos.clone(), elbow: pos.clone(), elbowPrev: pos.clone(), t: 1, tearT: 0, held: false }));
    this.av.head.children[0].position.z = 0;
    this.init = false;
  }
  dispose() { dynRoot.remove(this.av.root); dynRoot.remove(this.spineMesh); disposeTree(this.av.root, true); }
  headPosition(out = new THREE.Vector3()) { return this.rag && this.ragdoll ? out.copy(this.rag.P[5].p) : out.copy(this.pos).add(this.headOffset); }
  bodyCenter(out = new THREE.Vector3()) { return this.rag && this.ragdoll ? this.rag.center(out) : out.copy(this.pos).add(_vDown); }
  ensureRag() {
    if (this.rag) return;
    if (!this.init) { const r = this.ragdoll; this.ragdoll = false; this.update(0.016); this.ragdoll = r; }
    this.rag = new Rag(THREE, this, CFG, world);
    this.velApplied.set(0, 0, 0);
  }

  // ragdoll: верле-скелет (ragdoll.js) двигает нашу модель
  updateRag(dt) {
    this.ensureRag();
    const R = this.rag, P = R.P, A = this.av;
    R.att[0] = this.hasArm[0]; R.att[1] = this.hasArm[1]; R.att[2] = this.hasHead;
    // внешние толчки (удары, взрывы, пила) приходят через vel и angularVelocity
    const dv = _v.copy(this.vel).sub(this.velApplied);
    if (dv.lengthSq() > 1e-5 || this.angularVelocity.lengthSq() > 1e-5) R.impulse(dv, this.angularVelocity, R.center(_v2));
    this.angularVelocity.set(0, 0, 0);
    R.run(dt);
    R.velocity(this.vel); this.velApplied.copy(this.vel);
    this.pos.copy(P[1].p).addScaledVector(R.tu, 0.165);
    _m4.makeBasis(R.tr, R.tu, _v.copy(R.tf).negate());
    this.bodyQ.setFromRotationMatrix(_m4);
    this.headOffset.copy(P[5].p).sub(this.pos);
    for (let h = 0; h < 2; h++) { const st = this.hs[h]; st.prev.copy(st.cur); st.cur.copy(P[h ? 11 : 8].p); st.elbow.copy(P[h ? 10 : 7].p); }
    if (this.pos.y < (currentMap ? currentMap.killY ?? -40 : -40)) { this.dead = true; return; }

    _m4.makeBasis(_v2.copy(R.hu).cross(_v3.copy(R.hf).negate()), R.hu, _v3.copy(R.hf).negate());
    this.headQ.setFromRotationMatrix(_m4);
    const hands = [0, 1].map((h) => {
      const dir = _v.copy(P[h ? 11 : 8].p).sub(P[h ? 10 : 7].p);
      if (dir.lengthSq() < 1e-8) dir.set(0, -1, 0);
      dir.normalize();
      return { pos: P[h ? 11 : 8].p, quat: new THREE.Quaternion().setFromUnitVectors(_vFwd, dir).multiply(qz90(h === 0 ? -1 : 1)), curl: [0.3, 0.38, 0.4] };
    });
    A.setPose({ pos: P[5].p, quat: this.headQ }, hands, dt, this.pos, this.bodyQ, { neck: P[1].p, up: R.tu, right: R.tr, fwd: R.tf });
    A.neckLink.visible = false;
    A.setHeadVisible(this.hasHead);
    A.setArmVisible(0, this.hasArm[0]);
    A.setArmVisible(1, this.hasArm[1]);
    A.setElbows([this.hasArm[0] ? P[7].p : A.arms[0].elbowPos, this.hasArm[1] ? P[10].p : A.arms[1].elbowPos]);
    this.init = true;
    this.wasRagdoll = true;
    this.updateSpine(dt);
  }

  addPunchMark(point, normal, part) {
    let parent = this.av.head;
    if (part.startsWith('arm')) parent = this.av.arms[+part[3]].wrist;
    else if (part === 'body') {
      parent = this.av.segs.reduce((best, seg) => seg.position.distanceToSquared(point) < best.position.distanceToSquared(point) ? seg : best, this.av.segs[0]);
    }
    this.av.root.updateMatrixWorld(true);
    const localPoint = parent.worldToLocal(point.clone());
    const worldQ = parent.getWorldQuaternion(new THREE.Quaternion());
    const localNormal = normal.clone().applyQuaternion(worldQ.invert()).normalize();
    const radius = part.startsWith('arm') ? 0.018 : 0.027;
    const mark = new THREE.Mesh(
      new THREE.CircleGeometry(radius, 12),
      punchMarkMaterial,
    );
    mark.position.copy(localPoint).addScaledVector(localNormal, 0.006);
    mark.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), localNormal);
    mark.scale.set(1, 0.72, 1);
    parent.add(mark);
    this.hitMarks.push(mark);
    if (this.hitMarks.length > 8) {
      const oldest = this.hitMarks.shift();
      oldest.parent?.remove(oldest);
      oldest.geometry.dispose();
    }
  }

  updateSpine(dt) {
    if (!this.hasHead) { this.spineMesh.count = 0; return; }
    const from = this.av.neck;
    const to = new THREE.Vector3(0, -0.125, 0).applyQuaternion(this.ragdoll ? this.headQ : this.bodyQ).add(this.headPosition(_v2));
    const span = from.distanceTo(to);
    if (!this.spineReady) {
      for (let i = 0; i < 10; i++) {
        const t = i / 9;
        this.spineNodes[i].lerpVectors(from, to, t);
        this.spinePrev[i].copy(this.spineNodes[i]);
      }
      this.spineReady = true;
    }
    if (span <= 0.09) {
      for (let i = 0; i < 10; i++) {
        const t = i / 9;
        this.spineNodes[i].lerpVectors(from, to, t);
        this.spinePrev[i].copy(this.spineNodes[i]);
      }
      this.spineMesh.count = 0;
      return;
    }
    this.spineNodes[0].copy(from);
    this.spineNodes[9].copy(to);
    for (let i = 1; i < 9; i++) {
      const p = this.spineNodes[i], old = this.spinePrev[i];
      const damping = Math.exp(-1.7 * dt);
      const vx = (p.x - old.x) * damping;
      const vy = (p.y - old.y) * damping;
      const vz = (p.z - old.z) * damping;
      old.copy(p);
      p.x += vx;
      p.y += vy - CFG.GRAVITY * dt * dt * 0.45;
      p.z += vz;
    }
    for (let pass = 0; pass < 6; pass++) {
      this.spineNodes[0].copy(from);
      this.spineNodes[9].copy(to);
      for (let i = 0; i < 9; i++) {
        const a = this.spineNodes[i], b = this.spineNodes[i + 1];
        const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
        const distance = Math.hypot(dx, dy, dz) || 1e-5;
        if (distance <= 0.075) continue;
        const scale = (distance - 0.075) / distance;
        if (i === 0) {
          b.x -= dx * scale; b.y -= dy * scale; b.z -= dz * scale;
        } else if (i === 8) {
          a.x += dx * scale; a.y += dy * scale; a.z += dz * scale;
        } else {
          a.x += dx * scale * 0.5; a.y += dy * scale * 0.5; a.z += dz * scale * 0.5;
          b.x -= dx * scale * 0.5; b.y -= dy * scale * 0.5; b.z -= dz * scale * 0.5;
        }
      }
    }
    for (let i = 1; i < 9; i++) {
      const p = this.spineNodes[i];
      const contact = [p.x, p.y, p.z];
      if (world.resolveSphere(contact, 0.012, 1)) {
        p.set(contact[0], contact[1], contact[2]);
        this.spinePrev[i].lerp(p, 0.65);
      }
    }
    this.spineNodes[0].copy(from);
    this.spineNodes[9].copy(to);
    this.spineMesh.count = 9;
    for (let i = 0; i < 9; i++) {
      const start = this.spineNodes[i], end = this.spineNodes[i + 1];
      this.spineDirection.subVectors(end, start);
      const length = this.spineDirection.length();
      this.spineMiddle.copy(start).add(end).multiplyScalar(0.5);
      this.spineRotation.setFromUnitVectors(ragdollAxis, this.spineDirection.divideScalar(length || 1));
      this.spineScale.set(1, length, 1);
      this.spineMatrix.compose(this.spineMiddle, this.spineRotation, this.spineScale);
      this.spineMesh.setMatrixAt(i, this.spineMatrix);
    }
    this.spineMesh.instanceMatrix.needsUpdate = true;
  }

  update(dt) {
    if (this.ragdoll && dt > 0) { this.updateRag(dt); return; }
    const v = this.vel;
    if (this.grounded) this.downTimer = Math.max(0, this.downTimer - dt);
    for (let h = 0; h < 2; h++) this.punchCooldown[h] = Math.max(0, this.punchCooldown[h] - dt);
    if (!this.headHeld) {
      if (this.ragdoll && this.hasHead) {
        const headMotion = _v.copy(this.headOffset).sub(this.headPrev).multiplyScalar(Math.exp(-2.8 * dt));
        this.headPrev.copy(this.headOffset);
        this.headOffset.add(headMotion);
        this.headOffset.addScaledVector(this.headOffset, -28 * dt * dt);
        this.headOffset.y -= CFG.GRAVITY * dt * dt;
        if (this.headOffset.length() > 0.2) this.headOffset.setLength(0.2);
      } else {
        this.headOffset.multiplyScalar(Math.exp(-8 * dt));
        this.headPrev.copy(this.headOffset);
      }
    }

    if (this.ragdoll) {
      const angularSpeed = this.angularVelocity.length();
      if (angularSpeed > 1e-4) {
        this.bodyTurn.setFromAxisAngle(_v3.copy(this.angularVelocity).divideScalar(angularSpeed), angularSpeed * dt);
        this.bodyQ.premultiply(this.bodyTurn).normalize();
      }
      this.angularVelocity.multiplyScalar(Math.exp(-(this.downTimer > 0 ? 1.8 : (this.grounded ? 8 : 2.8)) * dt));
    } else {
      const sp = Math.hypot(v.x, v.z);
      if (sp > 0.5) {
        const ty = Math.atan2(-v.x, -v.z);
        let d = ty - this.yaw; d = Math.atan2(Math.sin(d), Math.cos(d));
        this.yaw += d * Math.min(1, dt * 3);
      }
      this.bodyQ.setFromAxisAngle(_v3.set(0, 1, 0), this.yaw);
    }

    v.y -= CFG.GRAVITY * dt;
    this.pos.addScaledVector(v, dt);
    const bodyOffset = _v2.set(0, -0.5, 0).applyQuaternion(this.bodyQ);
    const bp = [this.pos.x + bodyOffset.x, this.pos.y + bodyOffset.y, this.pos.z + bodyOffset.z];
    const b0 = bp.slice();
    this.grounded = false;
    for (let it = 0; it < 2; it++) {
      if (world.resolveSphere(bp, 0.2)) {
        const n = world.lastNormal;
        const vn = v.x * n[0] + v.y * n[1] + v.z * n[2];
        const surf = world.lastCollider ? world.lastCollider.surface : 'normal';
        if (vn < 0) { const rest = surf === 'bouncy' ? 0.9 : 0.05; v.x -= n[0] * vn * (1 + rest); v.y -= n[1] * vn * (1 + rest); v.z -= n[2] * vn * (1 + rest); }
        if (n[1] > 0.5) {
          this.grounded = true;
          const drag = surf === 'slippery' ? 0.5 : (this.ragdoll ? (this.downTimer > 0 ? 5 : 12) : 4);
          const f = Math.exp(-drag * dt);
          v.x *= f; v.z *= f;
        }
      }
    }
    if (this.ragdoll && this.downTimer <= 0 && this.grounded) {
      v.set(0, 0, 0);
      this.angularVelocity.set(0, 0, 0);
    }
    this.pos.x += bp[0] - b0[0]; this.pos.y += bp[1] - b0[1]; this.pos.z += bp[2] - b0[2];
    if (this.hasHead) {
      const hp = [this.pos.x + this.headOffset.x, this.pos.y + this.headOffset.y, this.pos.z + this.headOffset.z];
      if (world.resolveSphere(hp, 0.15)) {
        this.headOffset.set(hp[0] - this.pos.x, hp[1] - this.pos.y, hp[2] - this.pos.z);
        this.headPrev.copy(this.headOffset);
      }
    }
    if (this.pos.y < (currentMap ? currentMap.killY ?? -40 : -40)) { this.dead = true; return; }
    v.multiplyScalar(Math.exp(-(this.ragdoll ? 0.35 : 0.05) * dt));

    const A = this.av;
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.bodyQ);
    fwd.y = 0;
    if (fwd.lengthSq() < 1e-5) fwd.set(0, 0, -1);
    fwd.normalize();
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.bodyQ);
    right.y = 0;
    if (right.lengthSq() < 1e-5) right.set(1, 0, 0);
    right.normalize();

    if (!this.init) {
      const rest = [0, 1].map(() => ({ pos: this.pos, quat: this.bodyQ, curl: [0, 0, 0] }));
      A.setPose({ pos: this.headPosition(_v2), quat: this.bodyQ }, rest, dt, this.pos, this.bodyQ);
    }
    const handPoses = [0, 1].map((h) => {
      const S = A.arms[h].shoulderPos;
      const st = this.hs[h];
      const s = h === 0 ? -1 : 1;
      if (!this.init) { st.cur.copy(S); st.prev.copy(S); st.plant.copy(S); }
      if (st.held) {
        st.prev.copy(st.cur);
        st.t = 1;
      } else if (this.ragdoll) {
        const inertia = _v.copy(st.cur).sub(st.prev).multiplyScalar(Math.exp(-1.4 * dt));
        st.prev.copy(st.cur);
        st.cur.add(inertia);
        st.cur.y -= CFG.GRAVITY * dt * dt;
        for (let it = 0; it < 3; it++) {
          const delta = _v2.copy(st.cur).sub(S);
          const dist = delta.length();
          const reach = 0.6;
          if (dist > reach) st.cur.copy(S).addScaledVector(delta, reach / dist);
          const contact = [st.cur.x, st.cur.y, st.cur.z];
          if (world.resolveSphere(contact, 0.055)) {
            st.cur.set(contact[0], contact[1], contact[2]);
            st.prev.lerp(st.cur, 0.65);
          }
        }
        st.plant.copy(st.cur);
        st.t = 1;
      } else {
        const gx = S.x + right.x * s * 0.06 + fwd.x * 0.2, gz = S.z + right.z * s * 0.06 + fwd.z * 0.2;
        const hit = world.raycast(gx, S.y + 0.15, gz, 0, -1, 0, 1.5);
        const want = hit ? new THREE.Vector3(gx, S.y + 0.15 - hit.t + 0.035, gz) : new THREE.Vector3(S.x + fwd.x * 0.1, S.y - 0.6, S.z + fwd.z * 0.1);
        const other = this.hs[1 - h];
        if (st.t >= 1 && st.plant.distanceTo(want) > 0.34 && (other.t >= 0.5)) {
          st.from.copy(st.cur); st.plant.copy(want); st.t = 0;
        }
        if (st.t < 1) {
          st.t = Math.min(1, st.t + dt / 0.17);
          st.cur.lerpVectors(st.from, st.plant, st.t);
          st.cur.y += Math.sin(st.t * Math.PI) * 0.13;
        } else {
          st.cur.copy(st.plant);
          if (hit) { st.cur.y = want.y; st.plant.y = want.y; }
        }
        st.prev.copy(st.cur);
      }
      return { pos: st.cur, quat: this.bodyQ.clone().multiply(qz90(h === 0 ? -1 : 1)), curl: [0.3, 0.38, 0.4] };
    });
    this.init = true;
    A.setPose({ pos: this.headPosition(_v2), quat: this.bodyQ }, handPoses, dt, this.pos, this.bodyQ);
    A.neckLink.visible = false;
    A.setHeadVisible(this.hasHead);
    A.setArmVisible(0, this.hasArm[0]);
    A.setArmVisible(1, this.hasArm[1]);
    if (this.ragdoll) {
      const elbows = [];
      for (let h = 0; h < 2; h++) {
        const st = this.hs[h], arm = A.arms[h];
        if (!this.hasArm[h]) { elbows.push(arm.elbowPos); continue; }
        if (!this.wasRagdoll) {
          st.elbow.copy(arm.elbowPos);
          st.elbowPrev.copy(st.elbow);
        } else {
          const inertia = _v.copy(st.elbow).sub(st.elbowPrev).multiplyScalar(Math.exp(-2.2 * dt));
          st.elbowPrev.copy(st.elbow);
          st.elbow.add(inertia);
          st.elbow.y -= CFG.GRAVITY * dt * dt;
          for (let it = 0; it < 5; it++) {
            constrainArmJoint(st.elbow, arm.shoulderPos, 0.14, 0.34);
            constrainArmJoint(st.elbow, arm.wrist.position, 0.14, 0.34);
            const contact = [st.elbow.x, st.elbow.y, st.elbow.z];
            if (world.resolveSphere(contact, 0.04, 1)) {
              st.elbow.set(contact[0], contact[1], contact[2]);
              st.elbowPrev.lerp(st.elbow, 0.65);
            }
          }
        }
        elbows.push(st.elbow);
      }
      A.setElbows(elbows);
    } else {
      for (let h = 0; h < 2; h++) {
        this.hs[h].elbow.copy(A.arms[h].elbowPos);
        this.hs[h].elbowPrev.copy(this.hs[h].elbow);
      }
    }
    this.wasRagdoll = this.ragdoll;
    this.updateSpine(dt);
  }
}

class Piece {
  constructor(kind, side, pos, quat) {
    this.kind = kind; this.side = side;
    this.mesh = kind === 'head' ? buildHeadPiece(THREE, DUMMY_COLORS) : buildArmPiece(THREE, DUMMY_COLORS, side === 0);
    this.mesh.position.copy(pos); this.mesh.quaternion.copy(quat);
    this.pos = pos.clone();
    this.vel = new THREE.Vector3();
    this.spin = new THREE.Vector3();
    this.held = -1;
    this.holdOffset = new THREE.Vector3();
    this.holdRotation = new THREE.Quaternion();
    this.r = kind === 'head' ? 0.13 : 0.1;
    dynRoot.add(this.mesh);
  }
  grabBy(hand) {
    const H = hands[hand];
    this.held = hand;
    this.holdOffset.copy(this.pos).sub(H.world).applyQuaternion(H.quat.clone().invert());
    this.holdRotation.copy(H.quat).invert().multiply(this.mesh.quaternion);
  }
  update(dt) {
    if (this.held >= 0) {
      const H = hands[this.held];
      this.pos.copy(this.holdOffset).applyQuaternion(H.quat).add(H.world);
      this.mesh.quaternion.copy(H.quat).multiply(this.holdRotation);
      this.mesh.position.copy(this.pos);
      return;
    }
    this.vel.y -= CFG.GRAVITY * dt;
    this.pos.addScaledVector(this.vel, dt);
    const p = [this.pos.x, this.pos.y, this.pos.z];
    if (world.resolveSphere(p, this.r)) {
      const n = world.lastNormal;
      const vn = this.vel.x * n[0] + this.vel.y * n[1] + this.vel.z * n[2];
      if (vn < 0) { this.vel.x -= n[0] * vn * 1.35; this.vel.y -= n[1] * vn * 1.35; this.vel.z -= n[2] * vn * 1.35; }
      const f = Math.exp(-3 * dt); this.vel.x *= f; this.vel.z *= f;
      this.spin.multiplyScalar(0.9);
      this.pos.set(p[0], p[1], p[2]);
    }
    const w = this.spin.length();
    if (w > 0.01) { _q.setFromAxisAngle(_v.copy(this.spin).normalize(), w * dt); this.mesh.quaternion.premultiply(_q); }
    this.mesh.position.copy(this.pos);
    if (this.pos.y < -80) this.dead = true;
  }
}

function disposeTree(o, keepShared) {
  o.traverse((n) => {
    if (n.geometry) n.geometry.dispose();
  });
}

function spawnDummy(targetName) {
  let list = dummySpawns;
  if (targetName) { const f = dummySpawns.filter((d) => d.name === targetName); if (f.length) list = f; }
  const ds = list.length ? list[Math.floor(Math.random() * list.length)] : null;
  const head = _v.set(P.x + camera.position.x, P.y + camera.position.y, P.z + camera.position.z);
  const pos = ds ? new THREE.Vector3(ds.pos[0], ds.pos[1] + 1.1, ds.pos[2]) : new THREE.Vector3(head.x - Math.sin(mouse.yaw) * 1.4, head.y, head.z - Math.cos(mouse.yaw) * 1.4);
  const yaw = Math.atan2(-(head.x - pos.x), -(head.z - pos.z));
  dummies.push(new Dummy(pos, yaw));
  if (dummies.length > CFG.MAX_DUMMIES) dummies.shift().dispose();
}

function clearDummies() {
  dummies.splice(0).forEach((d) => d.dispose());
  pieces.splice(0).forEach((p) => { dynRoot.remove(p.mesh); disposeTree(p.mesh); });
  clearTearEffects();
  hands.forEach((H) => { H.grab = null; });
}

/* ---- помощники для геймплея: увечья, смерть, очистка ---- */
const UP = new THREE.Vector3(0, 1, 0);
function spawnDummyAt(pos) {
  const head = headWorld;
  const yaw = Math.atan2(-(head.x - pos.x), -(head.z - pos.z));
  dummies.push(new Dummy(pos.clone(), yaw));
  if (dummies.length > CFG.MAX_DUMMIES) dummies.shift().dispose();
}

function severPart(d, part, dir, kick = 2) {
  const dv = dir && dir.lengthSq() > 1e-6 ? dir.clone().normalize() : UP.clone();
  if (part === 'head') {
    if (!d.hasHead) return null;
    const hp = d.headPosition(new THREE.Vector3()).clone();
    hands.forEach((H, i) => { if (H.grab && H.grab.ref === d && H.grab.part === 'head') releaseHandGrab(i); });
    d.hasHead = false; d.headHeld = false;
    const pc = new Piece('head', 0, hp, d.bodyQ);
    pc.vel.copy(d.vel).addScaledVector(dv, kick);
    pieces.push(pc);
    createTearEffects(d, pc, 'head');
    spawnBloodBurst(hp, dv, 18);
    return pc;
  }
  if (part.startsWith('arm')) {
    const a = +part[3];
    if (!d.hasArm[a]) return null;
    const st = d.hs[a];
    hands.forEach((H, i) => { if (H.grab && H.grab.ref === d && H.grab.part === part) releaseHandGrab(i); });
    const shoulder = d.av.arms[a].shoulderPos;
    const direction = st.cur.clone().sub(shoulder);
    if (direction.lengthSq() < 1e-6) direction.set(0, -1, 0);
    direction.normalize();
    const tearAt = shoulder.clone().addScaledVector(direction, 0.15);
    const armQuat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, -1), direction);
    d.hasArm[a] = false; st.held = false;
    const pc = new Piece('arm', a, tearAt, armQuat);
    pc.vel.copy(d.vel).addScaledVector(dv, kick);
    pieces.push(pc);
    createTearEffects(d, pc, 'arm', a);
    spawnBloodBurst(tearAt, dv, 14);
    return pc;
  }
  return null;
}

function killDummy(d, dir) {
  const dv = dir && dir.lengthSq() > 1e-6 ? dir.clone().normalize() : UP.clone();
  d.ragdoll = true; d.downTimer = 3;
  severPart(d, 'head', dv, 2.5); severPart(d, 'arm0', dv, 2); severPart(d, 'arm1', dv, 2);
  d.vel.addScaledVector(dv, 3);
  spawnBloodBurst(d.pos, dv, 24);
}

function severHand(h, dir) {
  const H = hands[h];
  if (H.severedT > 0 || !H.tracked) return;
  if (H.grab) releaseHandGrab(h);
  if (gp) gp.dropHand(h);
  const dv = dir && dir.lengthSq() > 1e-6 ? dir.clone().normalize() : UP.clone();
  const pc = new Piece('arm', h, H.world.clone(), H.quat);
  pc.vel.copy(H.vel).addScaledVector(dv, 1.5);
  pieces.push(pc);
  spawnBloodBurst(H.world, dv, 22);
  playSound('pop', 0.4); haptic(h, 1, 120);
  H.severedT = 20;
}

let dying = false;
function killPlayer(dir) {
  if (dying) return;
  dying = true;
  const dv = dir && dir.lengthSq() > 1e-6 ? dir : UP;
  spawnBloodBurst(headWorld, dv, 40);
  playSound('thud', 0.6);
  hudMap.textContent = 'Вы погибли';
  if (gp) { gp.dropHand(0); gp.dropHand(1); }
  setTimeout(() => { dying = false; hands.forEach((H) => { H.severedT = 0; }); respawn(); if (currentMap) hudMap.textContent = currentMap.name; }, 1200);
}

function clearDebris() {
  pieces.splice(0).forEach((p) => { dynRoot.remove(p.mesh); disposeTree(p.mesh); });
  hands.forEach((H) => { if (H.grab && H.grab.kind === 'piece') H.grab = null; });
  clearTearEffects();
  bloodDrops.length = 0;
  dummies.forEach((d) => { d.hitMarks.splice(0).forEach((m) => { m.parent && m.parent.remove(m); m.geometry.dispose(); }); });
}

// разрывы, найденные рэгдоллом: отделяем часть, а если её держала рука - кусок остаётся в руке
function processTears() {
  for (const d of dummies) {
    if (!d.rag || !d.rag.events.length) continue;
    for (const part of d.rag.events.splice(0)) {
      const P = d.rag.P;
      let holder = -1;
      hands.forEach((H, i) => { if (H.grab && H.grab.kind === 'dummy' && H.grab.ref === d && H.grab.part === part) holder = i; });
      const dir = part === 'head' ? _v.copy(P[5].p).sub(P[1].p) : _v.copy(P[+part[3] ? 11 : 8].p).sub(P[+part[3] ? 3 : 2].p);
      const pc = severPart(d, part, dir, 0.4);
      if (!pc) continue;
      pc.vel.copy(d.vel);
      if (holder >= 0) {
        pc.grabBy(holder);
        hands[holder].grab = { kind: 'piece', ref: pc, part: '' };
        haptic(holder, 0.9, 80);
      }
      playSound('pop', 0.35);
    }
  }
}

/* ---- взаимодействие рук с манекенами и кусками ---- */
function releaseHandGrab(h) {
  const H = hands[h], g = H.grab;
  if (!g) return;
  if (g.kind === 'piece') {
    g.ref.held = -1;
    g.ref.vel.copy(H.vel);
    g.ref.spin.set((Math.random() - 0.5) * 8, (Math.random() - 0.5) * 8, (Math.random() - 0.5) * 8);
  } else if (g.ref.rag) {
    g.ref.rag.holds.length = 0;      // отпущенная точка летит дальше по инерции верле
    g.ref.rag.wake();
  }
  H.grab = null;
}

function interactDummies(dt) {
  const hr = 0.065;
  for (const d of dummies) if (d.rag) d.rag.holds.length = 0;
  for (let h = 0; h < 2; h++) {
    const H = hands[h];
    if (!H.tracked) continue;
    const hv = H.vel;
    if (H.fist && H.grab) releaseHandGrab(h);

    if (H.fist && H.hasPrev) {
      const segment = H.world.clone().sub(H.prevWorld);
      const speed = segment.length() / Math.max(dt, 1e-4);
      if (speed >= 1.35) {
        const lengthSq = segment.lengthSq();
        const strikeDirection = segment.clone().normalize();
        let bestHit = null;
        let bestDistance = Infinity;
        for (const d of dummies) {
          if (d.punchCooldown[h] > 0) continue;
          const targets = [];
          if (d.hasHead) targets.push({ center: d.headPosition(), radius: 0.11, part: 'head' });
          targets.push({ center: d.bodyCenter(), radius: 0.16, part: 'body' });
          for (let a = 0; a < 2; a++) if (d.hasArm[a]) targets.push({ center: d.hs[a].cur.clone(), radius: 0.07, part: 'arm' + a });
          for (const target of targets) {
            const t = lengthSq > 1e-8 ? THREE.MathUtils.clamp(target.center.clone().sub(H.prevWorld).dot(segment) / lengthSq, 0, 1) : 0;
            const closest = H.prevWorld.clone().addScaledVector(segment, t);
            const distanceSq = closest.distanceToSquared(target.center);
            const reach = target.radius + 0.075;
            if (distanceSq <= reach * reach && distanceSq < bestDistance) {
              bestDistance = distanceSq;
              bestHit = { dummy: d, target, closest, distanceSq };
            }
          }
        }
        if (bestHit) {
          const d = bestHit.dummy, target = bestHit.target;
          const normal = bestHit.closest.clone().sub(target.center);
          if (normal.lengthSq() < 1e-6) normal.copy(strikeDirection).negate();
          normal.normalize();
          const hitPoint = target.center.clone().addScaledVector(normal, target.radius);
          strikeDirection.y += 0.12;
          strikeDirection.normalize();
          const impulse = THREE.MathUtils.clamp(1.7 + speed * 0.9, 2.5, 7.5);
          d.ragdoll = true;
          d.ensureRag();
          d.punchCooldown[h] = 0.16;
          // всему телу часть импульса, а в точку удара - основная (конечность летит сильнее)
          const imp = strikeDirection.clone().multiplyScalar(impulse);
          imp.y += 0.45;
          d.rag.impulse(_v2.copy(imp).multiplyScalar(0.4), null, null);
          d.rag.hitPoint(target.part === 'head' ? 5 : target.part === 'body' ? 1 : (target.part === 'arm1' ? 11 : 8), imp.multiplyScalar(1.1));
          d.addPunchMark(hitPoint, normal, target.part);
          playSound('thud', 0.55);
          haptic(h, 0.72, 55);
        }
      }
    }

    // толчки ладонью
    if (!H.fist) {
      for (const d of dummies) {
        const spheres = [[d.headPosition(), 0.1, d.hasHead], [d.bodyCenter(), 0.13, true]];
        for (const [c, r, on] of spheres) {
          if (!on) continue;
          const dx = c.x - H.world.x, dy = c.y - H.world.y, dz = c.z - H.world.z;
          const dist = Math.hypot(dx, dy, dz);
          if (dist < r + hr && dist > 1e-4) {
            const n = _v3.set(dx / dist, dy / dist, dz / dist);
            const rel = hv.x * n.x + hv.y * n.y + hv.z * n.z - (d.vel.x * n.x + d.vel.y * n.y + d.vel.z * n.z);
            if (rel > 0) {
              const impulse = n.clone().multiplyScalar(Math.min(rel, 7) * 0.72);
              d.vel.add(impulse);
              if (rel > 0.3) {
                d.ragdoll = true;
                const lever = H.world.clone().sub(d.pos);
                d.angularVelocity.add(new THREE.Vector3().crossVectors(lever, impulse).multiplyScalar(2.2));
              }
              if (d.vel.length() > 10) d.vel.setLength(10);
            }
            d.pos.addScaledVector(n, (r + hr - dist) * 0.5);
            if (rel > 1.5) haptic(h, 0.3, 25);
          }
        }
      }
    }

    // хват
    if (H.squeeze > 0.35 && !H.grab && !H.fist && !H.item && !H.itemGrabbing) {
      let best = null, bd = 0.34;
      const consider = (kind, ref, part, pos) => {
        const dd = pos.distanceTo(H.world);
        if (dd < bd) { bd = dd; best = { kind, ref, part, offset: pos.clone().sub(H.world) }; }
      };
      for (const d of dummies) {
        if (d.hasHead) consider('dummy', d, 'head', d.headPosition(_v2));
        consider('dummy', d, 'body', d.bodyCenter());
        for (let a = 0; a < 2; a++) if (d.hasArm[a]) consider('dummy', d, 'arm' + a, d.hs[a].cur);
      }
      for (const p of pieces) if (p.held < 0) consider('piece', p, '', p.pos);
      if (best) {
        H.grab = best;
        best.local = best.offset.clone().applyQuaternion(_q.copy(H.quat).invert());
        if (best.kind === 'piece') { best.ref.grabBy(h); }
        else {
          const d = best.ref;
          d.ragdoll = true; d.ensureRag();
          const P = d.rag.P;
          // какую точку скелета держим
          best.pi = best.part === 'head' ? 5 : best.part === 'body' ? (P[1].p.distanceTo(H.world) < P[0].p.distanceTo(H.world) ? 1 : 0) : (best.part === 'arm1' ? 11 : 8);
          best.local.copy(P[best.pi].p).sub(H.world).applyQuaternion(_q.copy(H.quat).invert());
          d.rag.wake();
        }
        haptic(h, 0.5, 40);
      }
    }
    if (H.grab) {
      const g = H.grab;
      if (H.squeeze < 0.2) {
        releaseHandGrab(h);
      } else if (g.kind === 'dummy') {
        const d = g.ref;
        if (!dummies.includes(d) || !d.rag) { H.grab = null; }
        else {
          // точка скелета тянется к руке; пока её держат, связь с телом становится "сырной" (см. ragdoll.js)
          const T = _v3.copy(g.local).applyQuaternion(H.quat).add(H.world);
          d.rag.holds.push({ i: g.pi, t: T.clone(), vmax: 30 / (1 + 2 * HM[g.pi]) });
          d.rag.wake();
        }
      }
    }
  }
  while (pieces.length > CFG.MAX_PIECES) { const p = pieces.shift(); dynRoot.remove(p.mesh); disposeTree(p.mesh); hands.forEach((H) => { if (H.grab && H.grab.ref === p) H.grab = null; }); }
}

/* ================================================================== */
/* Кнопки и GUI                                                        */
/* ================================================================== */
const tipPool = Array.from({ length: 6 }, () => new THREE.Vector3());

function interactUI(dt) {
  const tips = [];
  let n = 0;
  for (let h = 0; h < 2; h++) {
    if (!hands[h].tracked) continue;
    for (const f of ['index', 'middle', 'thumb']) {
      avatar.tipWorld(h, f, tipPool[n]);
      tips.push({ h, p: tipPool[n] });
      n++;
    }
  }

  for (const b of buttons) {
    if (!b.group.visible) continue;
    let target = 0, hh = 0;
    for (const t of tips) {
      _v.copy(t.p).applyMatrix4(b.inv);
      const inside = b.built.shape === 'cyl' ? Math.hypot(_v.x, _v.y) < b.built.half + 0.012 : (Math.abs(_v.x) < b.built.half + 0.012 && Math.abs(_v.y) < b.built.half + 0.012);
      if (!inside) continue;
      const top = b.built.plate + b.built.capH;
      if (_v.z > b.built.plate - 0.02 && _v.z < top + 0.012) {
        const d = Math.max(0, Math.min(b.built.travel, top - (_v.z - 0.01)));
        if (d > target) { target = d; hh = t.h; }
      }
    }
    b.depth += (target - b.depth) * Math.min(1, dt * (target > b.depth ? 40 : 14));
    b.built.cap.position.z = b.built.restZ - b.depth;
    b.cd -= dt;
    if (!b.pressed && b.depth > b.built.travel * 0.7 && b.cd <= 0) {
      b.pressed = true; b.cd = 0.25;
      haptic(hh, 0.6, 50);
      if (b.o.sound && b.o.sound !== 'none') playSound(b.o.sound);
      runActions(b.o.actions || []);
    } else if (b.pressed && b.depth < b.built.travel * 0.3) b.pressed = false;
  }

  for (const g of guis) {
    if (!g.group.visible) continue;
    let hover = -1;
    const now = new Set();
    for (const t of tips) {
      _v.copy(t.p).applyMatrix4(g.inv);
      if (Math.abs(_v.x) > g.panel.w / 2 + 0.02 || Math.abs(_v.y) > g.panel.h / 2 + 0.02 || _v.z < -0.05 || _v.z > 0.07) continue;
      const idx = g.panel.hit(_v.x, _v.y);
      if (idx < 0) continue;
      hover = idx;
      if (_v.z < 0.02) now.add(idx);
    }
    for (const idx of now) {
      if (!g.down.has(idx)) {
        playSound('click', 0.2);
        const hh = tips.length ? tips[0].h : 1; haptic(hh, 0.5, 40);
        const bt = g.buttons[idx];
        if (bt) runActions(bt.actions || []);
      }
    }
    g.down = now;
    g.panel.set(hover, now.size ? [...now][0] : -1);
  }
}

/* ================================================================== */
/* Действия кнопок                                                     */
/* ================================================================== */
function setVisible(entry, v) {
  entry.node.visible = v;
  if (entry.kind === 'block') world.setActive(entry.o.id, v && entry.o.collide !== false);
}

function runActions(list) {
  for (const a of list) {
    const targets = a.target ? (byName.get(a.target) || []) : [];
    switch (a.type) {
      case 'sound': playSound(a.value); break;
      case 'toggle': case 'toggleGui': targets.forEach((e) => setVisible(e, !e.node.visible)); break;
      case 'show': case 'openGui': targets.forEach((e) => setVisible(e, true)); break;
      case 'hide': case 'closeGui': targets.forEach((e) => setVisible(e, false)); break;
      case 'setColor': targets.forEach((e) => { if (e.kind === 'block') e.node.material.color.set(a.value || '#ffffff'); }); break;
      case 'spawnDummy': spawnDummy(a.target); break;
      case 'clearDummies': clearDummies(); break;
      case 'teleport': respawn(a.target); break;
      case 'loadMap': if (a.value) loadMap(a.value); break;
      case 'loadLobby': loadLobby(); break;
      case 'toggleDoor': if (gp) gp.door(a.target, 'toggle'); break;
      case 'openDoor': if (gp) gp.door(a.target, 'open'); break;
      case 'closeDoor': if (gp) gp.door(a.target, 'close'); break;
      default: break;
    }
  }
}

/* ================================================================== */
/* Загрузка карты                                                      */
/* ================================================================== */
function makeSky(top, bottom) {
  const g = new THREE.SphereGeometry(300, 24, 16);
  const pos = g.attributes.position, col = [];
  const t = new THREE.Color(top), b = new THREE.Color(bottom), c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i) / 300;
    c.copy(b).lerp(t, Math.min(1, Math.max(0, (y + 0.05) * 1.5)));
    col.push(c.r, c.g, c.b);
  }
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false, depthWrite: false }));
}

function register(name, entry, group) {
  if (!name) return;
  if (!byName.has(name)) byName.set(name, []);
  byName.get(name).push(entry);
  if (group && group !== name) { if (!byName.has(group)) byName.set(group, []); byName.get(group).push(entry); }   // группа - тоже адрес
}

function applyTransform(node, o) {
  node.position.set(o.pos[0], o.pos[1], o.pos[2]);
  node.rotation.set((o.rot[0] || 0) * Math.PI / 180, (o.rot[1] || 0) * Math.PI / 180, (o.rot[2] || 0) * Math.PI / 180, 'XYZ');
}

let loading = false;
let pendingLoad = null;
export async function loadMap(id) {
  if (loading) { pendingLoad = id; return; }   // запрос во время загрузки не теряем
  loading = true;
  try {
    let map = await Store.get(id);
    if (!map) { const lid = await Store.lobbyId(); map = lid ? await Store.get(lid) : null; }
    if (!map) throw new Error('Нет карт');

    clearDummies();
    if (gp) gp.clearMap();
    world.field = null;
    nodeById.clear();
    while (mapRoot.children.length) { const c = mapRoot.children.pop(); disposeTree(c); }
    if (skyMesh) { scene.remove(skyMesh); skyMesh = null; }
    buttons = []; guis = []; spawns = []; dummySpawns = []; byName.clear();
    currentMap = map;
    setMapSounds(map);

    skyMesh = makeSky(map.sky.top, map.sky.bottom);
    scene.add(skyMesh);
    scene.fog = new THREE.Fog(map.fog.color, map.fog.near, map.fog.far);
    const L = map.light || { ambient: 0.85, sun: 0.9 };
    mapRoot.add(new THREE.HemisphereLight(map.sky.top, '#74787c', L.ambient * 2.3));
    const sun = new THREE.DirectionalLight('#ffffff', L.sun * 2.4);
    sun.position.set(30, 60, 25);
    mapRoot.add(sun);

    const maps = await Store.list();
    const blocks = [];
    let mine = null;
    const recyclers = [];
    for (const o of map.objects) {
      switch (o.type) {
        case 'block': {
          const mesh = buildBlock(THREE, o, map);
          mesh.visible = o.visible !== false;
          mapRoot.add(mesh);
          blocks.push({ ...o, visible: o.visible !== false });
          register(o.name, { kind: 'block', o, node: mesh }, o.group);
          nodeById.set(o.id, mesh);
          break;
        }
        case 'mine': {
          mine = new Mine(o.seed || 1337, o.params);
          mapRoot.add(mine.buildMesh(THREE));
          break;
        }
        case 'recycler': recyclers.push(o); break;
        case 'spawn': spawns.push(o); break;
        case 'dummyspawn': dummySpawns.push(o); break;
        case 'button': {
          const built = buildButton(THREE, o);
          applyTransform(built.group, o);
          built.group.visible = o.visible !== false;
          mapRoot.add(built.group);
          built.group.updateMatrixWorld(true);
          buttons.push({ o, built, group: built.group, inv: built.group.matrixWorld.clone().invert(), depth: 0, pressed: false, cd: 0 });
          register(o.name, { kind: 'button', o, node: built.group }, o.group);
          break;
        }
        case 'gui': case 'maplist': {
          let def = o;
          if (o.type === 'maplist') {
            def = { ...o, buttons: maps.filter((m) => !m.lobby).map((m) => ({ label: m.name, actions: [{ type: 'sound', value: 'chime' }, { type: 'loadMap', value: m.id }] })) };
            if (!def.buttons.length) def.text = 'Карт пока нет. Создай их в редакторе.';
          }
          const panel = buildGuiPanel(THREE, def);
          applyTransform(panel.group, o);
          panel.group.visible = o.visible !== false;
          mapRoot.add(panel.group);
          panel.group.updateMatrixWorld(true);
          guis.push({ o, panel, group: panel.group, buttons: def.buttons, inv: panel.group.matrixWorld.clone().invert(), down: new Set() });
          register(o.name, { kind: 'gui', o, node: panel.group }, o.group);
          break;
        }
        default: break;
      }
    }
    world.setObjects(blocks);
    world.field = mine;
    if (gp) gp.onMapReady({ map, mine, recyclers, nodeById, byName, buttons });
    respawn();
    hudMap.textContent = map.name;
    if (!map.lobby) history.replaceState(null, '', '?map=' + encodeURIComponent(map.id));
    else history.replaceState(null, '', location.pathname);
  } catch (e) {
    console.error(e);
    hudMap.textContent = 'Ошибка загрузки карты: ' + e.message;
  } finally {
    loading = false;
    if (pendingLoad) { const next = pendingLoad; pendingLoad = null; loadMap(next); }
  }
}

async function loadLobby() {
  const id = await Store.lobbyId();
  if (id) await loadMap(id);
}

/* ================================================================== */
/* Главный цикл                                                        */
/* ================================================================== */
const clock = new THREE.Clock();

function frame() {
  const dt = Math.min(0.05, clock.getDelta()) || 0.016;

  if (!inXR) {
    _e.set(mouse.pitch, mouse.yaw, 0, 'YXZ');
    camera.quaternion.setFromEuler(_e);
    camera.position.set(0, CFG.DESK.eye, 0);
  }
  readInput(dt);
  for (const H of hands) if (H.severedT > 0) { H.severedT -= dt; H.tracked = false; H.fist = false; }
  if (gp) gp.preUpdate(dt);
  physics(dt);

  // возврат в лобби: обе стики нажаты секунду
  if (inXR && hands[0].stick && hands[1].stick) { comboT += dt; if (comboT > 1) { comboT = -5; loadLobby(); } }
  else if (comboT > -4) comboT = 0; else comboT += dt;

  headWorld.set(P.x + camera.position.x * playerScale, P.y + camera.position.y * playerScale, P.z + camera.position.z * playerScale);
  avatar.setPose(
    { pos: headWorld, quat: camera.quaternion },
    hands.map((H) => ({ pos: H.world, quat: H.quat, curl: H.curl })),
    dt,
  );
  avatar.setArmVisible(0, hands[0].tracked);
  avatar.setArmVisible(1, hands[1].tracked);

  interactUI(dt);
  interactDummies(dt);
  if (gp) gp.update(dt);
  for (const d of dummies) d.update(dt);
  processTears();
  for (let i = dummies.length - 1; i >= 0; i--) if (dummies[i].dead) dummies.splice(i, 1)[0].dispose();
  for (const p of pieces) p.update(dt);
  for (let i = pieces.length - 1; i >= 0; i--) if (pieces[i].dead) { dynRoot.remove(pieces[i].mesh); pieces.splice(i, 1); }
  updateTearEffects(dt);
  updateBlood(dt);
  updateBleeders(dt);

  if (skyMesh) skyMesh.position.copy(headWorld);
  renderer.render(scene, camera);
  if (gp) gp.cameraRender();
}

gp = createGameplay({
  THREE, scene, rig, camera, mapRoot, dynRoot, world, P, V, hands, headWorld, avatar,
  dummies, pieces, CFG, Store, playSound, haptic, aimRay,
  isXR: () => inXR, keys,
  spawnDummyAt, severPart, killDummy, severHand, killPlayer, clearDebris, clearDummies,
  spawnBloodBurst, loadMap, respawn, setScale: (v) => { playerScale = v; }, getScale: () => playerScale,
  toDisposeTree: disposeTree,
});

/* ================================================================== */
/* Старт                                                               */
/* ================================================================== */
const overlay = document.getElementById('overlay');
const msg = document.getElementById('msg');

async function enterVR() {
  try {
    const session = await navigator.xr.requestSession('immersive-vr', { optionalFeatures: ['local-floor', 'bounded-floor'] });
    await renderer.xr.setSession(session);
  } catch (e) {
    msg.textContent = 'Не удалось войти в VR: ' + e.message;
  }
}

renderer.xr.addEventListener('sessionstart', () => {
  inXR = true; overlay.style.display = 'none'; hudMap.style.display = 'none';
  avatar.setHeadVisible(false);
  respawn();
});
renderer.xr.addEventListener('sessionend', () => {
  if (gp) setTimeout(() => gp.camera.flush(true), 300);
  inXR = false; overlay.style.display = ''; hudMap.style.display = '';
  respawn();
});

document.getElementById('btnDesktop').addEventListener('click', () => {
  overlay.style.display = 'none';
  canvas.requestPointerLock && canvas.requestPointerLock();
  playSound('none');
});

(async function boot() {
  const btnVR = document.getElementById('btnVR');
  if (navigator.xr && (await navigator.xr.isSessionSupported('immersive-vr').catch(() => false))) {
    btnVR.disabled = false;
    btnVR.addEventListener('click', enterVR);
  } else {
    btnVR.textContent = 'VR недоступен в этом браузере';
    msg.textContent = 'WebXR требует HTTPS или localhost. На Quest см. README.';
  }
  await Store.init();
  const q = new URLSearchParams(location.search).get('map');
  if (q) await loadMap(q); else await loadLobby();
  renderer.setAnimationLoop(frame);
})();

// для отладки из консоли
window.__gt = { P, V, hands, world, loadMap, runActions, dummies, pieces, spawnDummy, get gp() { return gp; } };
