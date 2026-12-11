// Геймплей поверх базовой игры: предметы, шахта и залежи, рюкзак, динамит, пила,
// переработчик с магазином, меню владельца (левая рука, X), двери.
// Подключается из game.js через createGameplay(ctx).

import {
  ITEM_DEFS, SHOP_ORDER, SPAWNABLE_ITEMS, HITS, ORE_NAMES, ORE_SIZES, ORE_PRICE, SIZE_NAMES, ORE_TYPES,
  oreValue, buildOreModel, buildItemModel, buildDeposit, buildRecycler, RECYCLER,
} from './items.js';
import { colliderOverlap } from './world.js';
import { createCameraSystem, CAM_MODES, CAM_RES } from './camera.js';

const COIN_KEY = 'ape_run_coins';
const ORE_COLORS = { gold: '#d4a63c', sapphire: '#7c62b0', diamond: '#a8d4dc', emerald: '#4f9a6a' };

export function createGameplay(ctx) {
  const { THREE, scene, world, P, V, hands, headWorld, avatar, dummies, playSound, haptic, aimRay } = ctx;
  const root = new THREE.Group();
  scene.add(root);

  const S = {
    coins: 0, items: [], deposits: [], recyclers: [], doors: [], mine: null, worn: null,
    time: 0,
  };
  try { S.coins = Math.max(0, parseInt(localStorage.getItem(COIN_KEY) || '0', 10) || 0); } catch (e) { /* без хранилища */ }
  const saveCoins = () => { try { localStorage.setItem(COIN_KEY, String(S.coins)); } catch (e) { /* ок */ } };

  const O = { god: false, instant: false, grav: 1, speed: 1, open: false, tab: 0, itemIdx: 0, mapIdx: 0, maps: [], gun: null, fly: false, flySpeed: 5, gunCd: 0 };

  const v1 = new THREE.Vector3(), v2 = new THREE.Vector3(), v3 = new THREE.Vector3(), v4 = new THREE.Vector3();
  const q1 = new THREE.Quaternion(), q2 = new THREE.Quaternion();
  const X = new THREE.Vector3(1, 0, 0), Y = new THREE.Vector3(0, 1, 0), NZ = new THREE.Vector3(0, 0, -1);
  const rand = (a, b) => a + Math.random() * (b - a);

  /* ================================================================ */
  /* Частицы и вспышки                                                 */
  /* ================================================================ */
  const PCAP = 320;
  const pMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(0.02, 0.02, 0.02), new THREE.MeshBasicMaterial({ color: 0xffffff }), PCAP);
  pMesh.count = 0; pMesh.frustumCulled = false;
  pMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  pMesh.setColorAt(0, new THREE.Color('#ffffff'));
  root.add(pMesh);
  const parts = [];
  const pm = new THREE.Matrix4(), pq = new THREE.Quaternion(), ps = new THREE.Vector3(), pc = new THREE.Color();

  function burst(pos, color, n, speed = 2, dir = null, size = 1, gravity = 9) {
    for (let i = 0; i < n; i++) {
      if (parts.length >= PCAP) parts.shift();
      const v = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.3, Math.random() - 0.5).normalize().multiplyScalar(rand(0.3, 1) * speed);
      if (dir) v.addScaledVector(dir, speed * 0.7);
      parts.push({ pos: pos.clone(), vel: v, life: rand(0.5, 1.2), size: size * rand(0.6, 1.5), color: new THREE.Color(color), gravity });
    }
  }
  function updateParticles(dt) {
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i];
      p.life -= dt;
      if (p.life <= 0) { parts.splice(i, 1); continue; }
      p.vel.y -= p.gravity * dt;
      p.pos.addScaledVector(p.vel, dt);
    }
    pMesh.count = parts.length;
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      ps.setScalar(p.size * Math.min(1, p.life * 3));
      pm.compose(p.pos, pq, ps);
      pMesh.setMatrixAt(i, pm);
      pMesh.setColorAt(i, p.color);
    }
    pMesh.instanceMatrix.needsUpdate = true;
    if (pMesh.instanceColor) pMesh.instanceColor.needsUpdate = true;
  }

  const safeKill = (dir) => { if (!O.god) ctx.killPlayer(dir); };
  const safeSever = (h, dir) => { if (!O.god) ctx.severHand(h, dir); };

  const flashes = [];
  function flash(pos, radius) {
    const m = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), new THREE.MeshBasicMaterial({ color: '#f0a548', transparent: true, opacity: 0.85, depthWrite: false }));
    m.position.copy(pos); m.scale.setScalar(0.2);
    root.add(m);
    flashes.push({ m, t: 0, radius });
  }
  function updateFlashes(dt) {
    for (let i = flashes.length - 1; i >= 0; i--) {
      const f = flashes[i];
      f.t += dt;
      const k = f.t / 0.35;
      f.m.scale.setScalar(0.2 + f.radius * 0.5 * Math.min(1, k));
      f.m.material.opacity = Math.max(0, 0.85 * (1 - k));
      if (k >= 1) { root.remove(f.m); f.m.geometry.dispose(); f.m.material.dispose(); flashes.splice(i, 1); }
    }
  }

  /* ================================================================ */
  /* UI-панель на canvas (тап пальцем)                                 */
  /* ================================================================ */
  const THEME = { bg: '#1e2226', border: '#4a5058', title: '#eef0f2', text: '#b8bec5', btn: '#363c42', hover: '#4b535b', press: '#6c7782', on: '#4f7a5e', off: '#3a3f45', dis: '#2a2e32', dim: '#7d848b' };

  class UIPanel {
    constructor(w, h, ppm, draw) {
      this.w = w; this.h = h; this.ppm = ppm; this.drawFn = draw;
      this.cv = document.createElement('canvas'); this.cv.width = w; this.cv.height = h;
      this.c = this.cv.getContext('2d');
      this.tex = new THREE.CanvasTexture(this.cv); this.tex.colorSpace = THREE.SRGBColorSpace;
      this.group = new THREE.Group();
      this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(w / ppm, h / ppm), new THREE.MeshBasicMaterial({ map: this.tex, side: THREE.DoubleSide }));
      this.group.add(this.mesh);
      this.rects = []; this.hover = -1; this.pressed = new Set(); this.dirty = true;
      this.inv = new THREE.Matrix4(); this.tmp = new THREE.Vector3();
    }
    btn(x, y, w, h, label, fn, o = {}) {
      const i = this.rects.length;
      this.rects.push({ x, y, w, h, fn, disabled: !!o.disabled });
      const c = this.c;
      const down = this.pressed.has(i), hov = this.hover === i;
      c.fillStyle = o.disabled ? THEME.dis : down ? THEME.press : o.on ? (hov ? '#5d8c6d' : THEME.on) : hov ? THEME.hover : (o.toggle ? THEME.off : THEME.btn);
      c.fillRect(x, y, w, h);
      c.strokeStyle = THEME.border; c.lineWidth = 2; c.strokeRect(x, y, w, h);
      c.fillStyle = o.disabled ? THEME.dim : '#eef0f2';
      c.font = (o.font || 'bold ' + Math.min(30, h * 0.5) + 'px') + ' sans-serif';
      c.textAlign = 'center'; c.textBaseline = 'middle';
      c.fillText(label, x + w / 2, y + h / 2 + 1, w - 10);
    }
    text(str, x, y, size = 28, color = THEME.text, align = 'left', bold = false) {
      const c = this.c;
      c.fillStyle = color; c.font = (bold ? 'bold ' : '') + size + 'px sans-serif'; c.textAlign = align; c.textBaseline = 'middle';
      c.fillText(str, x, y);
    }
    redraw() {
      const c = this.c;
      this.rects = [];
      c.fillStyle = THEME.bg; c.fillRect(0, 0, this.w, this.h);
      c.strokeStyle = THEME.border; c.lineWidth = 4; c.strokeRect(2, 2, this.w - 4, this.h - 4);
      this.drawFn(this);
      this.tex.needsUpdate = true;
      this.dirty = false;
    }
    // tips - массив Vector3 (мировые). Возвращает true при срабатывании.
    update(tips) {
      this.group.updateWorldMatrix(true, false);
      this.inv.copy(this.group.matrixWorld).invert();
      let hover = -1; const now = new Set();
      for (const t of tips) {
        this.tmp.copy(t).applyMatrix4(this.inv);
        const px = this.tmp.x * this.ppm + this.w / 2, py = this.h / 2 - this.tmp.y * this.ppm;
        if (this.tmp.z < -0.05 || this.tmp.z > 0.07) continue;
        for (let i = 0; i < this.rects.length; i++) {
          const r = this.rects[i];
          if (px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h) { hover = i; if (this.tmp.z < 0.022) now.add(i); }
        }
      }
      let fired = false;
      for (const i of now) {
        if (!this.pressed.has(i) && !this.rects[i].disabled) {
          playSound('click', 0.2);
          this.rects[i].fn();
          fired = true;
        }
      }
      const changed = hover !== this.hover || now.size !== this.pressed.size || [...now].some((i) => !this.pressed.has(i));
      this.hover = hover; this.pressed = now;
      if (changed || fired || this.dirty) this.redraw();
      return fired;
    }
    dispose() { this.tex.dispose(); this.mesh.geometry.dispose(); this.mesh.material.dispose(); }
  }

  /* ================================================================ */
  /* Предметы                                                          */
  /* ================================================================ */
  function makeItem(kind, key, pos, opt = {}) {
    const it = {
      kind, key, ore: opt.ore, size: opt.size, def: kind === 'tool' ? ITEM_DEFS[key] : null,
      mesh: kind === 'tool' ? buildItemModel(key) : buildOreModel(opt.ore, opt.size),
      pos: pos.clone(), vel: new THREE.Vector3(), spin: new THREE.Vector3(),
      held: -1, holdOff: new THREE.Vector3(), holdQ: new THREE.Quaternion(), natural: true,
      radius: kind === 'tool' ? ITEM_DEFS[key].radius : 0.075 + (opt.size || 0) * 0.02,
      worn: false, contents: [], fuse: -1, lit: false, running: false, cd: 0, tipPrev: [], hasTipPrev: false,
      sleep: 0, engT: 0, sparkT: 0, wornYaw: 0, spillT: 0, dead: false, invM: 1, invI: 25, rest: 0.2, shape: null,
    };
    if (kind === 'tool') {
      const k = it.def.scale;
      it.shape = it.def.shape.map((c) => [c[0] * k, c[1] * k, c[2] * k, c[3] * k]);
      it.mesh.quaternion.setFromAxisAngle(Y, Math.random() * 6.28);
      it.spin.set(rand(-1.5, 1.5), 0, rand(-1.5, 1.5));
    } else {
      it.shape = [[0, 0, 0, it.radius]];
      it.rest = 0.35;
      it.mesh.quaternion.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5, Math.random() + 0.2).normalize();
    }
    let R = 0.06;
    for (const c of it.shape) R = Math.max(R, Math.hypot(c[0], c[1], c[2]) + c[3]);
    it.invI = 1 / (0.3 * R * R);
    it.mesh.position.copy(it.pos);
    root.add(it.mesh);
    S.items.push(it);
    // ограничение числа свободных кусков руды
    const free = S.items.filter((x) => x.kind === 'ore' && x.held < 0);
    if (free.length > 60) removeItem(free[0]);
    return it;
  }

  function removeItem(it) {
    it.dead = true;
    if (it.held >= 0) { hands[it.held].item = null; it.held = -1; }
    if (S.worn === it) S.worn = null;
    if (it === camItem) { camItem = null; if (camPanel) { camPanel.dispose(); camPanel = null; } cam.setItem(null); menu.dirty = true; }
    root.remove(it.mesh);
    ctx.toDisposeTree(it.mesh);
    const i = S.items.indexOf(it);
    if (i >= 0) S.items.splice(i, 1);
  }

  const gripWorld = (it, out) => {
    if (!it.def || !it.def.grip) return out.copy(it.pos);
    return out.set(it.def.grip[0], it.def.grip[1], it.def.grip[2]).multiplyScalar(it.def.scale).applyQuaternion(it.mesh.quaternion).add(it.pos);
  };

  function canonicalQuat(it, out) {
    const d = it.def;
    if (d.holdX) return out.setFromUnitVectors(X, NZ);
    v4.set(d.hold[0], d.hold[1], d.hold[2]).normalize();
    return out.setFromUnitVectors(Y, v4);
  }

  function grab(it, h) {
    const H = hands[h];
    if (it.worn) { it.worn = false; if (S.worn === it) S.worn = null; }
    it.held = h; H.item = it; it.sleep = 0; it.hasTipPrev = false;
    it.natural = true;
    if (it.natural) {
      q1.copy(H.quat).invert();
      it.holdOff.copy(it.pos).sub(H.world).applyQuaternion(q1);
      it.holdQ.copy(q1).multiply(it.mesh.quaternion);
    } else canonicalQuat(it, it.holdQ);
    haptic(h, 0.45, 40);
  }

  function release(h) {
    const H = hands[h], it = H.item;
    if (!it) return;
    H.item = null; H.extra = null; it.held = -1; it.hasTipPrev = false;
    it.vel.copy(H.vel); if (it.vel.length() > 14) it.vel.setLength(14);
    it.spin.set(rand(-1, 1), rand(-1, 1), rand(-1, 1));
    it.running = false;
    H.grabCd = 0.3;
    if (it.key === 'backpack') {
      if (it.pos.distanceTo(backAnchor(v1)) < 0.4 && !S.worn) { it.worn = true; S.worn = it; it.vel.set(0, 0, 0); it.spin.set(0, 0, 0); playSound('click', 0.3); }
    }
  }

  function dropHand(h) { if (hands[h].item) release(h); }

  // якорь рюкзака на спине
  const headFwd = new THREE.Vector3();
  const _bu = new THREE.Vector3();
  function bodyFwd(out) {
    // устойчиво при взгляде вниз/вверх: добавляем «верх» головы, он смотрит вперёд при наклоне вниз
    out.set(0, 0, -1).applyQuaternion(ctx.camera.quaternion);
    _bu.set(0, 1, 0).applyQuaternion(ctx.camera.quaternion);
    const sg = out.y < 0 ? 1 : -1;
    out.x += sg * _bu.x; out.z += sg * _bu.z; out.y = 0;
    if (out.lengthSq() < 1e-6) out.set(0, 0, -1);
    return out.normalize();
  }
  const _bq = new THREE.Quaternion(), _bflip = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);
  const _bv = new THREE.Vector3();
  // рюкзак привязан к торсу: сегмент 2 спины, смещение назад в системе сегмента
  function backFrame(outPos, outQuat) {
    const av = ctx.avatar;
    if (!av || !av.segs || !av.segs[2]) return false;
    const seg = av.segs[2];
    seg.getWorldQuaternion(_bq);
    seg.getWorldPosition(outPos);
    outPos.add(_bv.set(0, 0.02, 0.17).applyQuaternion(_bq));
    if (outQuat) outQuat.copy(_bq).multiply(_bflip);
    return true;
  }
  function backAnchor(out) {
    if (backFrame(out, null)) return out;
    const f = bodyFwd(headFwd), s = ctx.getScale();
    return out.set(headWorld.x - f.x * 0.2 * s, headWorld.y - 0.4 * s, headWorld.z - f.z * 0.2 * s);
  }

  function mouthWorld(it, out) {
    const k = it.def.scale;
    return out.set(0, 0.32 * k, 0).applyQuaternion(it.mesh.quaternion).add(it.pos);
  }

  /* ---- залежи ---- */
  function spawnDeposits(mine) {
    for (const d of mine.deposits) {
      const node = new THREE.Group();
      node.position.set(d.pos[0], d.pos[1], d.pos[2]);
      node.quaternion.setFromUnitVectors(Y, new THREE.Vector3(d.normal[0], d.normal[1], d.normal[2]));
      root.add(node);
      const dep = { ore: d.ore, node, center: new THREE.Vector3(d.pos[0] + d.normal[0] * 0.28, d.pos[1] + d.normal[1] * 0.28, d.pos[2] + d.normal[2] * 0.28), normal: new THREE.Vector3(d.normal[0], d.normal[1], d.normal[2]), hits: 0, alive: true, respawnT: 0, model: null };
      buildDeposit(d.ore, 0.62).then((m) => { if (!node.parent) return; m.position.y = -0.04; node.add(m); dep.model = m; if (!dep.alive) m.visible = false; });
      S.deposits.push(dep);
    }
  }

  function hitDeposit(dep, tier, h) {
    if (!dep.alive) return;
    dep.hits++;
    const need = HITS[tier][dep.ore];
    if (O.instant) dep.hits = need;
    const stage = Math.min(3, Math.floor((dep.hits / need) * 4));
    if (dep.model) dep.model.userData.setStage(stage);
    burst(dep.center, ORE_COLORS[dep.ore], 7, 2.2, dep.normal, 1);
    playSound('hit', 0.45);
    haptic(h, 0.7, 50);
    if (dep.hits >= need) breakDeposit(dep);
  }

  function breakDeposit(dep) {
    dep.alive = false; dep.respawnT = 120;
    if (dep.model) dep.model.visible = false;
    burst(dep.center, ORE_COLORS[dep.ore], 26, 3.2, dep.normal, 1.3);
    playSound('chime', 0.25);
    const n = 2 + (Math.random() < 0.45 ? 1 : 0);
    const sizes = ORE_SIZES[dep.ore];
    for (let i = 0; i < n; i++) {
      const size = sizes[Math.floor(Math.random() * sizes.length)];
      const it = makeItem('ore', 'ore', v1.copy(dep.center).addScaledVector(dep.normal, 0.1).add(v2.set(rand(-0.12, 0.12), rand(0, 0.12), rand(-0.12, 0.12))), { ore: dep.ore, size });
      it.vel.copy(dep.normal).multiplyScalar(rand(0.8, 1.8)).add(v3.set(rand(-1, 1), rand(0.2, 1.2), rand(-1, 1)));
      it.spin.set(rand(-6, 6), rand(-6, 6), rand(-6, 6));
    }
  }

  function updateDeposits(dt) {
    for (const d of S.deposits) {
      if (d.alive) continue;
      d.respawnT -= dt;
      if (d.respawnT <= 0) { d.alive = true; d.hits = 0; if (d.model) { d.model.visible = true; d.model.userData.setStage(0); } }
    }
  }

  /* ---- инструменты ---- */
  const tipV = new THREE.Vector3(), tipVel = new THREE.Vector3();
  function bodyTargets(d) {
    const list = [];
    if (d.hasHead) list.push({ c: d.headPosition(new THREE.Vector3()), r: 0.17, part: 'head' });
    list.push({ c: d.bodyCenter(), r: 0.23, part: 'body' });
    for (let a = 0; a < 2; a++) if (d.hasArm[a]) list.push({ c: d.hs[a].cur.clone(), r: 0.1, part: 'arm' + a });
    return list;
  }

  const SAW_PTS = Array.from({ length: 12 }, (_, i) => [0.08 + i * 0.058, 0.01, 0]);   // вся шина, а не только кончик
  function updateTool(it, dt) {
    const d = it.def, h = it.held, H = hands[h];
    it.cd -= dt;
    if (d.tool === 'chainsaw') {
      const run = H.trigger > 0.5;
      if (run !== it.running) { it.running = run; if (run) haptic(h, 0.3, 40); }
      if (it.running) {
        it.engT -= dt;
        if (it.engT <= 0) { playSound('engine', 0.12); haptic(h, 0.18, 30); it.engT = 0.13; }
      }
    }
    if (d.tool === 'dynamite') { updateDynamiteLight(it, h); return; }
    if (!d.tips) return;
    const pts = d.tool === 'chainsaw' ? SAW_PTS : d.tips;
    for (let i = 0; i < pts.length; i++) {
      v1.set(pts[i][0], pts[i][1], pts[i][2]).multiplyScalar(d.scale).applyQuaternion(it.mesh.quaternion).add(it.pos);
      if (!it.tipPrev[i]) it.tipPrev[i] = new THREE.Vector3();
      const prev = it.tipPrev[i];
      const speed = it.hasTipPrev ? v1.distanceTo(prev) / Math.max(dt, 1e-4) : 0;
      tipVel.copy(v1).sub(prev);
      if (tipVel.lengthSq() > 1e-9) tipVel.normalize(); else tipVel.set(0, 0, 0);
      const sawing = d.tool === 'chainsaw' && it.running;
      const swing = d.tool === 'chainsaw' ? sawing : speed > 2.2;
      if (swing && it.cd <= 0) {
        // залежи
        for (const dep of S.deposits) {
          if (!dep.alive) continue;
          if (v1.distanceTo(dep.center) < 0.42) {
            hitDeposit(dep, d.tier, h);
            it.cd = sawing ? 0.32 : 0.4;
            if (sawing) playSound('grind', 0.2);
            break;
          }
        }
      }
      if (it.cd <= 0 && (swing || speed > 2.5)) {
        // манекены
        outer: for (const dm of dummies) {
          for (const t of bodyTargets(dm)) {
            if (v1.distanceTo(t.c) > t.r + (sawing ? 0.05 : 0)) continue;
            const dir = v2.copy(tipVel.lengthSq() > 0 ? tipVel : v3.set(0, 0.3, 0)).clone();
            if (d.tool === 'axe' || sawing) {
              if (t.part === 'body') {
                dm.ragdoll = true; dm.downTimer = 2; dm.vel.addScaledVector(dir, 1.5); ctx.spawnBloodBurst(v1, dir, 10);
                if (sawing) { dm.sawT = (dm.sawT || 0) + 0.12; if (dm.sawT > 0.5) safeKillDummy(dm, dir); }
              }
              else ctx.severPart(dm, t.part, dir, 3);
              playSound(sawing ? 'grind' : 'hit', 0.4); haptic(h, 0.8, 70);
              it.cd = sawing ? 0.1 : 0.45;
            } else if (d.tool === 'pick' && speed > 2.5) {
              dm.ragdoll = true; dm.downTimer = 2; dm.vel.addScaledVector(dir, 2.5 + speed * 0.3); dm.vel.y += 0.4;
              ctx.spawnBloodBurst(v1, dir, 5);
              playSound('hit', 0.5); haptic(h, 0.7, 60);
              it.cd = 0.4;
            } else continue;
            break outer;
          }
        }
      }
      prev.copy(v1);
    }
    it.hasTipPrev = true;
  }

  function safeKillDummy(d, dir) { ctx.killDummy(d, dir); }

  /* ---- динамит ---- */
  function updateDynamiteLight(it, h) {
    if (it.lit) return;
    const k = it.def.scale, other = 1 - h;
    v1.set(it.def.button[0], it.def.button[1], it.def.button[2]).multiplyScalar(k).applyQuaternion(it.mesh.quaternion).add(it.pos);
    let press = ctx.keys && ctx.keys.KeyF && !ctx.isXR();
    if (hands[other].tracked && hands[other].severedT <= 0) {
      avatar.tipWorld(other, 'index', v2);
      if (v2.distanceTo(v1) < 0.05) press = true;
    }
    if (press) lightDynamite(it);
  }

  function lightDynamite(it) {
    if (it.lit) return;
    it.lit = true; it.fuse = 10;
    playSound('click', 0.4); if (it.held >= 0) haptic(it.held, 0.5, 60);
  }

  function updateDynamite(it, dt) {
    if (!it.lit) return;
    it.fuse -= dt; it.sparkT -= dt;
    if (it.sparkT <= 0) {
      it.sparkT = 0.05;
      v1.set(it.def.fuseTip[0], it.def.fuseTip[1], it.def.fuseTip[2]).multiplyScalar(it.def.scale).applyQuaternion(it.mesh.quaternion).add(it.pos);
      burst(v1, '#ffb347', 2, 0.9, null, 0.7, 2);
      if (Math.random() < 0.15) playSound('fuse', 0.1);
    }
    if (it.fuse <= 0) explode(it);
  }

  function explode(it) {
    const pos = it.pos.clone();
    const h = it.held;
    if (h >= 0) { pos.copy(hands[h].world); safeSever(h, Y); }
    removeItem(it);
    flash(pos, 4);
    burst(pos, '#e8923a', 50, 6, null, 1.6, 4);
    burst(pos, '#5b5f63', 40, 4, null, 2.4, 1);
    playSound('boom', 0.6);
    for (const d of dummies.slice()) {
      const c = d.pos.clone(); const dist = c.distanceTo(pos);
      const dir = c.sub(pos).normalize(); dir.y += 0.5;
      if (dist < 3.2) ctx.killDummy(d, dir);
      else if (dist < 6) { d.ragdoll = true; d.downTimer = 2; d.vel.addScaledVector(dir, (1 - dist / 6) * 9); }
    }
    const dh = headWorld.distanceTo(pos);
    if (dh < 5) {
      const dir = v1.copy(headWorld).sub(pos).normalize(); dir.y = Math.max(dir.y, 0.3);
      V.addScaledVector(dir, (1 - dh / 5) * 11);
      for (const hh of [0, 1]) haptic(hh, 1, 150);
      if (dh < 1.1) safeKill(dir);
    }
    for (const dep of S.deposits) if (dep.alive && dep.center.distanceTo(pos) < 2.8) breakDeposit(dep);
    for (const o of S.items) {
      if (o.held >= 0 || o.worn) continue;
      const dist = o.pos.distanceTo(pos);
      if (dist < 5) { o.sleep = 0; o.vel.addScaledVector(v1.copy(o.pos).sub(pos).normalize(), (1 - dist / 5) * 10 + 1); o.vel.y += 2; o.spin.set(rand(-8, 8), rand(-8, 8), rand(-8, 8)); }
      if (o.lit && dist < 5) o.fuse = Math.min(o.fuse, 0.25);
    }
  }

  /* ---- физика свободных предметов: твёрдое тело из сфер по форме модели ---- */
  const _n = new THREE.Vector3(), _r = new THREE.Vector3(), _vp = new THREE.Vector3(), _c = new THREE.Vector3(), _w = new THREE.Vector3(), _corr = new THREE.Vector3();
  function stepFree(it, dt) {
    if (it.sleep > 0.6) {
      for (const H of hands) if (H.tracked && H.world.distanceTo(it.pos) < 0.9) { it.sleep = 0; break; }
      if (it.sleep > 0.6) return;
    }
    const sub = 2, h = dt / sub, G = ctx.CFG.GRAVITY;
    let touching = false, impact = 0;
    for (let st = 0; st < sub; st++) {
      it.vel.y -= G * h;
      it.pos.addScaledVector(it.vel, h);
      const w = it.spin.length();
      if (w > 1e-4) { q1.setFromAxisAngle(v1.copy(it.spin).normalize(), Math.min(w, 30) * h); it.mesh.quaternion.premultiply(q1).normalize(); }
      _corr.set(0, 0, 0); let nc = 0;
      for (const sp of it.shape) {
        _r.set(sp[0], sp[1], sp[2]).applyQuaternion(it.mesh.quaternion);
        _w.copy(it.pos).add(_r);
        const p = [_w.x, _w.y, _w.z];
        if (!world.resolveSphere(p, sp[3], 2)) continue;
        _corr.x += p[0] - _w.x; _corr.y += p[1] - _w.y; _corr.z += p[2] - _w.z; nc++;
        _n.set(world.lastNormal[0], world.lastNormal[1], world.lastNormal[2]);
        _vp.crossVectors(it.spin, _r).add(it.vel);
        const vn = _vp.dot(_n);
        if (vn < 0) {
          _c.crossVectors(_r, _n);
          const j = -(1 + it.rest) * vn / (it.invM + _c.lengthSq() * it.invI);
          it.vel.addScaledVector(_n, j * it.invM);
          it.spin.addScaledVector(_c, j * it.invI);
          _vp.crossVectors(it.spin, _r).add(it.vel);
          _vp.addScaledVector(_n, -_vp.dot(_n));
          const vt = _vp.length();
          if (vt > 1e-4) {
            _vp.divideScalar(vt); _c.crossVectors(_r, _vp);
            const jt = Math.min(vt / (it.invM + _c.lengthSq() * it.invI), 0.7 * j);
            it.vel.addScaledVector(_vp, -jt * it.invM);
            it.spin.addScaledVector(_c, -jt * it.invI);
          }
          impact = Math.max(impact, -vn);
        }
        touching = true;
      }
      if (nc) it.pos.addScaledVector(_corr, 1 / Math.sqrt(nc));
    }
    if (touching) {
      const f = Math.exp(-1.2 * dt); it.vel.x *= f; it.vel.z *= f;
      it.spin.multiplyScalar(Math.exp(-2.2 * dt));
      if (impact > 2.5) playSound('thud', Math.min(0.25, impact * 0.03));
    } else it.spin.multiplyScalar(Math.exp(-0.15 * dt));
    if (touching && it.vel.lengthSq() < 0.015 && it.spin.lengthSq() < 0.2) it.sleep += dt; else it.sleep = 0;
    if (it.pos.y < -60) removeItem(it);
  }

  // руки толкают свободные предметы
  function handsPush(it) {
    for (let h = 0; h < 2; h++) {
      const H = hands[h];
      if (!H.tracked || H.item || H.squeeze > 0.3 || H.itemGrabbing || it.key === 'backpack') continue;   // тянется схватить: не отпихиваем
      for (const sp of it.shape) {
        _r.set(sp[0], sp[1], sp[2]).applyQuaternion(it.mesh.quaternion);
        _w.copy(it.pos).add(_r);
        _n.copy(_w).sub(H.world);
        const dist = _n.length();
        if (dist < sp[3] + 0.06 && dist > 1e-4) {
          _n.divideScalar(dist);
          const rel = H.vel.dot(_n);
          if (rel > 0.2) {
            it.sleep = 0;
            it.vel.addScaledVector(_n, Math.min(rel, 8) * 0.9);
            _c.crossVectors(_r, _n);
            it.spin.addScaledVector(_c, Math.min(rel, 8) * 0.8);
            haptic(h, 0.2, 20);
          }
          it.pos.addScaledVector(_n, (sp[3] + 0.06 - dist) * 0.5);
        }
      }
    }
  }

  /* ---- рюкзак ---- */
  const _wq = new THREE.Quaternion();
  function updatePack(it, dt) {
    if (it.worn) {
      if (backFrame(it.pos, _wq)) {
        if (!it.wornInit) { it.mesh.quaternion.copy(_wq); it.wornInit = true; }
        else it.mesh.quaternion.slerp(_wq, Math.min(1, dt * 16));
      } else {
        const f = bodyFwd(v1);
        const target = Math.atan2(f.x, f.z);
        let d = target - it.wornYaw; d = Math.atan2(Math.sin(d), Math.cos(d));
        it.wornYaw += d * Math.min(1, dt * 8);
        backAnchor(it.pos);
        it.mesh.quaternion.setFromAxisAngle(Y, it.wornYaw);
      }
      it.vel.set(0, 0, 0);
    } else it.wornInit = false;
    // высыпание как из стакана: только когда горловина смотрит ниже горизонта
    if (!it.worn && it.contents.length) {
      v1.set(0, 1, 0).applyQuaternion(it.mesh.quaternion);
      it.spillT -= dt;
      const tilt = -v1.y;
      if (tilt > 0.12 && it.spillT <= 0) {
        it.spillT = Math.max(0.05, 0.3 - tilt * 0.25);
        const c = it.contents.pop();
        const m = mouthWorld(it, v2).clone();
        const o = makeItem('ore', 'ore', m, { ore: c.ore, size: c.size });
        o.vel.copy(it.vel).addScaledVector(v1, 0.9);
        o.pickGrace = 0.6;
        playSound('pop', 0.08);
      }
    }
  }

  function tryStoreOre(o) {
    for (const p of S.items) {
      if (p.key !== 'backpack' || p.contents.length >= 40) continue;
      mouthWorld(p, v1);
      v2.copy(o.pos).sub(v1);
      if (o.pickGrace > 0) continue;
      if (Math.hypot(v2.x, v2.z) < 0.17 && v2.y > -0.12 && v2.y < 0.22) {
        // направление «вниз» относительно рюкзака: горловина обращена вверх
        v3.set(0, 1, 0).applyQuaternion(p.mesh.quaternion);
        if (v3.y < 0.25) continue;
        p.contents.push({ ore: o.ore, size: o.size });
        removeItem(o);
        playSound('coin', 0.12);
        if (p.held >= 0) haptic(p.held, 0.3, 30);
        return true;
      }
    }
    return false;
  }

  /* ---- захват и отпускание ---- */
  function handleGrabs(dt) {
    for (let h = 0; h < 2; h++) {
      const H = hands[h];
      H.grabCd = (H.grabCd || 0) - dt;
      H.itemGrabbing = false;
      if (!H.tracked) { if (H.item) release(h); continue; }
      const sq = H.squeeze;
      if (H.item) {
        if (sq < 0.25) release(h);
        continue;
      }
      if (H.grab || sq < 0.35 || H.trigger > 0.65 || H.grabCd > 0) { H.sqPrev = sq; continue; }
      // из рюкзака на спине: рука у горловины
      if (S.worn && S.worn.contents.length && (H.sqPrev || 0) < 0.5 && sq > 0.5) {
        mouthWorld(S.worn, v1);
        if (H.world.distanceTo(v1) < 0.14) {
          const c = S.worn.contents.pop();
          const it = makeItem('ore', 'ore', H.world, { ore: c.ore, size: c.size });
          it.pickGrace = 0.5;
          grab(it, h);
          H.itemGrabbing = true; H.sqPrev = sq;
          continue;
        }
      }
      // ближайший предмет
      let best = null, bd = 0.24;
      for (const it of S.items) {
        if (it.held >= 0) continue;
        let reach = bd;
        if (it.worn) reach = 0.24;
        const dd = Math.min(H.world.distanceTo(it.pos), H.world.distanceTo(gripWorld(it, v2))) - (it.key === 'backpack' ? 0.1 : 0);
        if (dd < reach) { bd = dd; best = it; }
      }
      if (best && sq > 0.35) {
        H.itemGrabbing = true;
        if (sq > 0.55) grab(best, h);
      }
      H.sqPrev = sq;
    }
  }

  function updateHeld(it) {
    const H = hands[it.held];
    if (!H || !H.tracked) { if (H) { H.item = null; H.extra = null; } it.held = -1; return; }
    it.pos.copy(it.holdOff).applyQuaternion(H.quat).add(H.world);
    it.mesh.quaternion.copy(H.quat).multiply(it.holdQ);
    // форма предмета как продолжение руки: физика игрока толкается ею от мира
    if (it.kind === 'tool' && it.key !== 'backpack' && it.key !== 'camera') {
      if (!H.extra || H.extra.length !== it.shape.length) H.extra = it.shape.map(() => [0, 0, 0, 0]);
      for (let i = 0; i < it.shape.length; i++) {
        const c = it.shape[i];
        v1.set(c[0], c[1], c[2]).applyQuaternion(it.mesh.quaternion).add(it.pos).sub(H.world);
        const e = H.extra[i];
        e[0] = v1.x; e[1] = v1.y; e[2] = v1.z; e[3] = c[3];
      }
    } else H.extra = null;
  }

  /* ================================================================ */
  /* Переработчик и магазин                                            */
  /* ================================================================ */
  function addRecycler(o) {
    const group = buildRecycler();
    const R = RECYCLER;
    group.scale.setScalar(R.scale);
    group.position.set(o.pos[0], o.pos[1], o.pos[2]);
    const rotY = (o.rot ? o.rot[1] : 0) * Math.PI / 180;
    group.rotation.y = rotY;
    root.add(group);
    const rec = { group, o, pos: new THREE.Vector3(o.pos[0], o.pos[1], o.pos[2]), rotY, sel: 0, rollT: 0, showKey: null, showGroup: new THREE.Group(), panel: null, id: 'recycler-' + (o.id || S.recyclers.length) };
    group.add(rec.showGroup);
    rec.showGroup.position.set(R.showcase[0], R.showcase[1], R.showcase[2]);

    rec.panel = new UIPanel(740, 690, 1000, (p) => {
      const key = SHOP_ORDER[rec.sel], def = ITEM_DEFS[key];
      p.text('МАГАЗИН', 30, 44, 38, '#eef0f2', 'left', true);
      p.text('Монеты: ' + S.coins, 710, 44, 34, '#d9b45a', 'right', true);
      p.btn(30, 90, 90, 80, '<', () => selectShop(rec, -1));
      p.btn(620, 90, 90, 80, '>', () => selectShop(rec, 1));
      p.text(def.name, 370, 118, 36, '#eef0f2', 'center', true);
      p.text('Цена: ' + def.price, 370, 156, 30, '#b8bec5', 'center');
      p.btn(30, 190, 680, 90, S.coins >= def.price ? 'КУПИТЬ  (' + def.price + ')' : 'Не хватает монет', () => buyItem(rec), { disabled: S.coins < def.price, on: S.coins >= def.price });
      p.text('Руда в воронку сверху = монеты', 30, 318, 26, '#b8bec5');
      let y = 366;
      for (const t of ORE_TYPES) {
        const prices = ORE_SIZES[t].map((s) => ORE_PRICE[t][s]);
        p.text(ORE_NAMES[t], 30, y, 28, '#eef0f2', 'left', true);
        p.text(ORE_SIZES[t].map((s, i) => SIZE_NAMES[s] + ' ' + prices[i]).join('   '), 230, y, 26, '#b8bec5');
        y += 52;
      }
      p.text('Сапфир: только средний размер', 30, y + 8, 22, THEME.dim);
    });
    rec.panel.group.position.set(R.screen.x, R.screen.y, R.screen.z + 0.03);
    rec.panel.group.scale.setScalar(1 / 1.0);
    group.add(rec.panel.group);
    rec.panel.redraw();
    rec.panel.group.scale.setScalar(0.74 / 0.74);   // 740 px / 1000 ppm = 0.74 м, как и экран

    const deg = o.rot ? o.rot[1] : 0;
    const c = R.colliders[0];
    v1.set(c[3] * R.scale, c[4] * R.scale, c[5] * R.scale).applyAxisAngle(Y, rotY);
    world.addObject({ type: 'block', id: rec.id, pos: [o.pos[0] + v1.x, o.pos[1] + v1.y, o.pos[2] + v1.z], size: [c[0] * R.scale, c[1] * R.scale, c[2] * R.scale], rot: [0, deg, 0], collide: true });
    setShowcase(rec);
    S.recyclers.push(rec);
    return rec;
  }

  function setShowcase(rec) {
    const key = SHOP_ORDER[rec.sel];
    if (rec.showKey === key) return;
    rec.showKey = key;
    while (rec.showGroup.children.length) { const c = rec.showGroup.children.pop(); ctx.toDisposeTree(c); }
    const m = buildItemModel(key);
    m.scale.multiplyScalar(1.15 / RECYCLER.scale);
    rec.showGroup.add(m);
  }

  function selectShop(rec, d) {
    rec.sel = (rec.sel + d + SHOP_ORDER.length) % SHOP_ORDER.length;
    setShowcase(rec); rec.panel.dirty = true;
  }

  function recToWorld(rec, lx, ly, lz, out) {
    const s = RECYCLER.scale, c = Math.cos(rec.rotY), sn = Math.sin(rec.rotY);
    return out.set(rec.pos.x + (lx * c + lz * sn) * s, rec.pos.y + ly * s, rec.pos.z + (-lx * sn + lz * c) * s);
  }

  function buyItem(rec) {
    const key = SHOP_ORDER[rec.sel], def = ITEM_DEFS[key];
    if (S.coins < def.price) { playSound('buzz', 0.2); return; }
    S.coins -= def.price; saveCoins();
    const s = RECYCLER.slot;
    recToWorld(rec, s[0], s[1], s[2], v1);
    const it = makeItem('tool', key, v1);
    // вылетает вперёд из отверстия
    v2.set(Math.sin(rec.rotY), 0, Math.cos(rec.rotY));
    it.vel.copy(v2).multiplyScalar(1.1); it.vel.y = 0.5;
    it.spin.set(rand(-2, 2), rand(-2, 2), rand(-2, 2));
    playSound('chime', 0.3);
    rec.panel.dirty = true;
  }

  function updateRecyclers(dt, tips) {
    for (const rec of S.recyclers) {
      rec.showGroup.rotation.y += dt * 0.8;
      // руда в воронке
      const s = RECYCLER.scale, c = Math.cos(rec.rotY), sn = Math.sin(rec.rotY), F = RECYCLER.funnel;
      for (const it of S.items.slice()) {
        if (it.kind !== 'ore' || it.held >= 0) continue;
        const dx = it.pos.x - rec.pos.x, dz = it.pos.z - rec.pos.z;
        const lx = (dx * c - dz * sn) / s, lz = (dx * sn + dz * c) / s, ly = (it.pos.y - rec.pos.y) / s;
        if (lx > F.x0 && lx < F.x1 && lz > F.z0 && lz < F.z1 && ly > 1.0 && ly < 1.65) {
          const value = oreValue(it.ore, it.size);
          S.coins += value; saveCoins();
          rec.rollT = 0.9;
          recToWorld(rec, 0, 1.2, 0.16, v1);
          burst(v1, '#d9b45a', 6, 1.5, null, 0.8, 5);
          playSound('coin', 0.25);
          removeItem(it);
          rec.panel.dirty = true;
        }
      }
      if (rec.rollT > 0) {
        rec.rollT -= dt;
        const r = rec.group.userData.rollers;
        if (r) { r[0].rotation.z += dt * 9; r[1].rotation.z -= dt * 9; }
      }
      rec.panel.update(tips);
    }
  }

  /* ================================================================ */
  /* Двери                                                             */
  /* ================================================================ */
  const DOOR_RED = '#b3342d', DOOR_GREEN = '#3f9a52';
  function setDoorButtons(door, moving) {
    for (const b of door.buttons) b.built.cap.material.color.set(moving ? DOOR_RED : DOOR_GREEN);
  }
  function applyDoorPose(door) {
    const m = door.move, t = door.t;
    door.node.position.set(door.base[0] + m[0] * t, door.base[1] + m[1] * t, door.base[2] + m[2] * t);
    world.moveCollider(door.o.id, [door.base[0] + m[0] * t, door.base[1] + m[1] * t, door.base[2] + m[2] * t]);
  }
  function door(name, mode) {
    for (const d of S.doors) {
      if (d.o.name !== name && d.o.group !== name) continue;
      let dir = d.dir;
      if (mode === 'toggle') dir = d.dir !== 0 ? -d.dir : (d.t >= 1 ? -1 : 1);
      else if (mode === 'open') dir = d.t >= 1 ? 0 : 1;
      else if (mode === 'close') dir = d.t <= 0 ? 0 : -1;
      if (dir !== 0 && dir !== d.dir) { d.dir = dir; world.setActive(d.o.id, false); setDoorButtons(d, true); playSound('thud', 0.25); }
    }
  }
  function crush(door) {
    const c = world.byId.get(door.o.id);
    if (!c) return;
    const dir = v1.set(-door.move[0], -door.move[1], -door.move[2]).normalize().clone();
    for (let h = 0; h < 2; h++) {
      const H = hands[h];
      if (H.tracked && H.severedT <= 0 && colliderOverlap(c, H.world.x, H.world.y, H.world.z, 0.08)) safeSever(h, dir);
    }
    if (colliderOverlap(c, headWorld.x, headWorld.y, headWorld.z, 0.15) || colliderOverlap(c, headWorld.x, headWorld.y - 0.5, headWorld.z, 0.2)) safeKill(dir);
    for (const d of dummies.slice()) {
      const body = d.bodyCenter();
      if (colliderOverlap(c, body.x, body.y, body.z, 0.2)) { ctx.killDummy(d, dir); continue; }
      if (d.hasHead) { const hp = d.headPosition(new THREE.Vector3()); if (colliderOverlap(c, hp.x, hp.y, hp.z, 0.14)) ctx.severPart(d, 'head', dir, 2); }
      for (let a = 0; a < 2; a++) if (d.hasArm[a]) { const p = d.hs[a].cur; if (colliderOverlap(c, p.x, p.y, p.z, 0.07)) ctx.severPart(d, 'arm' + a, dir, 2); }
    }
  }
  function updateDoors(dt) {
    for (const d of S.doors) {
      if (d.dir === 0) continue;
      d.t += d.dir * dt / d.dur;
      const closing = d.dir < 0;
      if (d.t >= 1) { d.t = 1; d.dir = 0; } else if (d.t <= 0) { d.t = 0; d.dir = 0; }
      applyDoorPose(d);
      if (closing && d.deadly) crush(d);
      if (d.dir === 0) {
        if (d.o.collide !== false) world.setActive(d.o.id, true);
        setDoorButtons(d, false);
        playSound('click', 0.3);
      }
    }
  }

  /* ================================================================ */
  /* Меню владельца                                                    */
  /* ================================================================ */
  const TABS = ['Манекены', 'Предметы', 'Игрок', 'Мир', 'Экономика', 'Камера'];
  const SPAWN_LIST = [
    ...SPAWNABLE_ITEMS.map((k) => ({ label: ITEM_DEFS[k].name, make: (pos) => makeItem('tool', k, pos) })),
    ...ORE_TYPES.flatMap((t) => ORE_SIZES[t].map((s) => ({ label: ORE_NAMES[t] + ', ' + SIZE_NAMES[s], make: (pos) => makeItem('ore', 'ore', pos, { ore: t, size: s }) }))),
  ];
  const applyTuning = () => {
    ctx.CFG.GRAVITY = 9.8 * O.grav;
    ctx.CFG.PUSH_MAX_SPEED = 13 * O.speed; ctx.CFG.MAX_SPEED = 18 * O.speed; ctx.CFG.LAUNCH_MULT = 1.3 * O.speed;
  };
  const fixed = (v, d = 1) => v.toFixed(d);

  const cam = createCameraSystem(ctx);
  const menu = new UIPanel(740, 760, 1900, (p) => {
    const setTab = (d) => { O.tab = (O.tab + d + TABS.length) % TABS.length; p.dirty = true; if (O.tab === 3) refreshMaps(); };
    p.btn(20, 20, 90, 70, '<', () => setTab(-1));
    p.btn(630, 20, 90, 70, '>', () => setTab(1));
    p.text(TABS[O.tab], 370, 56, 38, '#eef0f2', 'center', true);
    p.text((O.tab + 1) + ' / ' + TABS.length, 370, 98, 20, THEME.dim, 'center');
    const row = (i) => 112 + i * 92;
    const wide = (i, label, fn, o) => p.btn(20, row(i), 700, 78, label, fn, o);
    const pair = (i, l1, f1, l2, f2) => { p.btn(20, row(i), 340, 78, l1, f1); p.btn(380, row(i), 340, 78, l2, f2); };
    const tog = (i, label, on, fn) => wide(i, label + ': ' + (on ? 'вкл' : 'выкл'), () => { fn(); p.dirty = true; }, { on, toggle: true });
    const spinner = (i, label, value, minus, plus) => {
      p.btn(20, row(i), 90, 78, '-', () => { minus(); p.dirty = true; });
      p.btn(630, row(i), 90, 78, '+', () => { plus(); p.dirty = true; });
      p.text(label, 370, row(i) + 22, 22, '#b8bec5', 'center');
      p.text(value, 370, row(i) + 55, 30, '#eef0f2', 'center', true);
    };
    if (O.tab === 0) {
      wide(0, 'Создать манекена', () => spawnDummyFront());
      wide(1, 'Создать 5 манекенов', () => { for (let i = 0; i < 5; i++) { const f = bodyFwd(v4); const a = (i - 2) * 0.7; ctx.spawnDummyAt(v3.set(headWorld.x + f.x * 2 + f.z * a, headWorld.y - 0.2, headWorld.z + f.z * 2 - f.x * a).clone()); } });
      tog(2, 'Пушка манекенов', O.gun === 'dummy', () => { O.gun = O.gun === 'dummy' ? null : 'dummy'; });
      wide(3, 'Убить всех манекенов', () => dummies.slice().forEach((d) => ctx.killDummy(d, Y)));
      wide(4, 'Убрать всех манекенов', () => ctx.clearDummies());
      spinner(5, 'Порог разрыва руки', fixed(ctx.CFG.tearArm, 2) + ' м', () => { ctx.CFG.tearArm = Math.max(0.1, +(ctx.CFG.tearArm - 0.04).toFixed(2)); }, () => { ctx.CFG.tearArm = Math.min(1.2, +(ctx.CFG.tearArm + 0.04).toFixed(2)); });
      spinner(6, 'Порог разрыва головы', fixed(ctx.CFG.tearHead, 2) + ' м', () => { ctx.CFG.tearHead = Math.max(0.1, +(ctx.CFG.tearHead - 0.04).toFixed(2)); }, () => { ctx.CFG.tearHead = Math.min(1.5, +(ctx.CFG.tearHead + 0.04).toFixed(2)); });
    } else if (O.tab === 1) {
      spinner(0, 'Предмет', SPAWN_LIST[O.itemIdx].label, () => { O.itemIdx = (O.itemIdx + SPAWN_LIST.length - 1) % SPAWN_LIST.length; }, () => { O.itemIdx = (O.itemIdx + 1) % SPAWN_LIST.length; });
      wide(1, 'Создать предмет', () => spawnItemFront());
      tog(2, 'Пушка предметов', O.gun === 'item', () => { O.gun = O.gun === 'item' ? null : 'item'; });
      wide(3, 'Динамит с зажжённым фитилём', () => { const it = ITEM_DEFS.dynamite && makeItem('tool', 'dynamite', spawnPointFront(1).add(new THREE.Vector3(0, 0.4, 0))); lightDynamite(it); });
      wide(4, 'Убрать все предметы', () => { for (const it of S.items.slice()) if (it.held < 0 && !it.worn && it.key !== 'camera') removeItem(it); });
    } else if (O.tab === 2) {
      spinner(0, 'Размер', ctx.getScale().toFixed(2) + 'x', () => ctx.setScale(Math.max(0.2, +(ctx.getScale() * 0.8).toFixed(3))), () => ctx.setScale(Math.min(5, +(ctx.getScale() * 1.25).toFixed(3))));
      tog(1, 'Полёт (триггер)', O.fly, () => { O.fly = !O.fly; });
      spinner(2, 'Скорость полёта', fixed(O.flySpeed) + ' м/с', () => { O.flySpeed = Math.max(1, O.flySpeed - 1); }, () => { O.flySpeed = Math.min(40, O.flySpeed + 1); });
      spinner(3, 'Гравитация', fixed(O.grav, 2) + 'x', () => { O.grav = Math.max(0, +(O.grav - 0.1).toFixed(2)); applyTuning(); }, () => { O.grav = Math.min(3, +(O.grav + 0.1).toFixed(2)); applyTuning(); });
      spinner(4, 'Скорость разгона', fixed(O.speed, 2) + 'x', () => { O.speed = Math.max(0.3, +(O.speed - 0.1).toFixed(2)); applyTuning(); }, () => { O.speed = Math.min(4, +(O.speed + 0.1).toFixed(2)); applyTuning(); });
      tog(5, 'Бессмертие', O.god, () => { O.god = !O.god; });
      wide(6, 'Сбросить всё к норме', () => { ctx.setScale(1); O.grav = 1; O.speed = 1; O.fly = false; O.god = false; applyTuning(); });
    } else if (O.tab === 3) {
      const m = O.maps[O.mapIdx];
      spinner(0, 'Карта', m ? m.name : '...', () => { if (O.maps.length) O.mapIdx = (O.mapIdx + O.maps.length - 1) % O.maps.length; }, () => { if (O.maps.length) O.mapIdx = (O.mapIdx + 1) % O.maps.length; });
      wide(1, 'Телепорт на карту', () => { if (m) { O.open = false; ctx.loadMap(m.id); } }, { disabled: !m });
      wide(2, 'Очистить карту (кровь, части)', () => clearMapDebris());
      wide(3, 'Вернуться в лобби', () => { O.open = false; ctx.Store.lobbyId().then((id) => id && ctx.loadMap(id)); });
      wide(4, 'Восстановить все залежи', () => { for (const d of S.deposits) { d.alive = true; d.hits = 0; if (d.model) { d.model.visible = true; d.model.userData.setStage(0); } } });
      wide(5, 'Респавн на точке', () => { O.open = false; ctx.respawn(); });
    } else if (O.tab === 5) {
      const C = cam.C;
      wide(0, camItem ? 'Создать камеру заново' : 'Создать камеру', () => { spawnCamera(); p.dirty = true; });
      wide(1, 'Убрать камеру', () => { if (camItem) removeItem(camItem); p.dirty = true; }, { disabled: !camItem });
      tog(2, 'Экран на камере', C.preview, () => { C.preview = !C.preview; });
      tog(3, 'Микрофон в записи', C.mic, () => { C.mic = !C.mic; });
      spinner(4, 'Качество', CAM_RES[C.res][0] + 'x' + CAM_RES[C.res][1], () => { C.res = Math.max(0, C.res - 1); cam.applyRes(); }, () => { C.res = Math.min(CAM_RES.length - 1, C.res + 1); cam.applyRes(); });
      wide(5, C.rec ? 'СТОП  ' + cam.fmt(C.recTime) : 'ЗАПИСЬ', () => { cam.toggleRec(); p.dirty = true; }, { on: C.rec, toggle: true });
      p.text(camItem ? 'Камера в мире: режим ' + CAM_MODES[C.mode] : 'Камеры нет. Создай - появится планшет перед тобой', 370, row(6) + 20, 20, THEME.dim, 'center');
      p.text('Кнопки ФОВ / СМУЗ / СТАРТ на самом планшете', 370, row(6) + 48, 20, THEME.dim, 'center');
      if (C.err) p.text(C.err.slice(0, 48), 370, 745, 16, '#d98080', 'center');
    } else {
      p.text('Монеты: ' + S.coins, 370, row(0) + 39, 36, '#d9b45a', 'center', true);
      pair(1, '+100', () => { S.coins += 100; saveCoins(); p.dirty = true; }, '+1000', () => { S.coins += 1000; saveCoins(); p.dirty = true; });
      pair(2, '+10 000', () => { S.coins += 10000; saveCoins(); p.dirty = true; }, 'Обнулить', () => { S.coins = 0; saveCoins(); p.dirty = true; });
      tog(3, 'Мгновенная добыча', O.instant, () => { O.instant = !O.instant; });
      wide(4, 'Починить отрубленные руки', () => { for (const H of hands) H.severedT = 0; });
    }
  });
  menu.group.visible = false;
  let camSec = -1, camSec2 = -1;
  scene.add(menu.group);
  menu.redraw();
  const MENU_W = 740 / 1900;

  /* ---- камера-планшет как предмет ---- */
  let camItem = null, camPanel = null;
  const _qPI = new THREE.Quaternion().setFromAxisAngle(Y, Math.PI);
  function drawCamPanel(p) {
    const C = cam.C;
    const row = (y, label, val, minus, plus) => {
      p.btn(8, y, 96, 66, '-', () => { minus(); p.dirty = true; });
      p.btn(496, y, 96, 66, '+', () => { plus(); p.dirty = true; });
      p.text(label + '  ' + val, 300, y + 34, 34, '#eef0f2', 'center', true);
    };
    row(4, 'ФОВ', C.fov, () => cam.setFov(C.fov - 5), () => cam.setFov(C.fov + 5));
    row(74, 'СМУЗ', Math.round(C.smooth * 100) + '%', () => cam.setSmooth(C.smooth - 0.1), () => cam.setSmooth(C.smooth + 0.1));
    p.btn(8, 144, 190, 66, ['ЛИЦО 1', 'ЛИЦО 3', 'СЕЛФИ', 'СВОБОДА'][C.mode], () => { cam.cycleMode(1); p.dirty = true; }, { font: 'bold 28px' });
    const pinned = !!(camItem && camItem.pinned);
    p.btn(206, 144, 150, 66, 'ЗАКРЕП', () => { if (camItem) camItem.pinned = !camItem.pinned; p.dirty = true; }, { on: pinned, toggle: true, font: 'bold 26px' });
    p.btn(364, 144, 228, 66, C.rec ? 'СТОП ' + cam.fmt(C.recTime) : 'СТАРТ', () => { cam.toggleRec(); p.dirty = true; }, { on: C.rec, toggle: true, font: 'bold 30px' });
  }
  function spawnCamera() {
    if (camItem) removeItem(camItem);
    const pt = spawnPointFront(0.7).add(v1.set(0, 0.35, 0));
    const it = makeItem('tool', 'camera', pt);
    it.vel.set(0, 0, 0); it.spin.set(0, 0, 0);
    v2.copy(pt);
    mTmp.lookAt(v2, headWorld, Y);
    it.mesh.quaternion.setFromRotationMatrix(mTmp).multiply(_qPI);   // экран к игроку
    camItem = it;
    camPanel = new UIPanel(600, 216, 2000, drawCamPanel);
    camPanel.group.position.set(0, -0.086, 0.0125);
    it.mesh.add(camPanel.group);
    camPanel.redraw();
    cam.setItem(it);
    playSound('click', 0.3);
  }
  cam.requestSpawn = spawnCamera;
  cam.onChange = () => { if (camPanel) camPanel.dirty = true; menu.dirty = true; };
  const mTmp = new THREE.Matrix4();

  function refreshMaps() {
    ctx.Store.list().then((l) => { O.maps = l; if (O.mapIdx >= l.length) O.mapIdx = 0; menu.dirty = true; });
  }

  function spawnPointFront(dist = 1.6) {
    const f = bodyFwd(v4);
    return v3.set(headWorld.x + f.x * dist, headWorld.y - 0.2, headWorld.z + f.z * dist).clone();
  }
  function spawnDummyFront() { const p = spawnPointFront(1.8); ctx.spawnDummyAt(p); }
  function spawnItemFront() { const it = SPAWN_LIST[O.itemIdx].make(spawnPointFront(1.0).add(new THREE.Vector3(0, 0.3, 0))); it.vel.set(0, 0, 0); }

  function clearMapDebris() {
    ctx.clearDebris();
    for (const it of S.items.slice()) if (it.held < 0 && !it.worn && it.key !== 'camera') removeItem(it);
    playSound('pop', 0.3);
  }

  // Лазер пушки
  const laserGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 0, -1)]);
  const laser = new THREE.Line(laserGeo, new THREE.LineBasicMaterial({ color: '#c8705c' }));
  laser.frustumCulled = false; laser.visible = false;
  root.add(laser);
  const laserDot = new THREE.Mesh(new THREE.SphereGeometry(0.025, 8, 6), new THREE.MeshBasicMaterial({ color: '#e0b090' }));
  laserDot.visible = false; root.add(laserDot);

  function updateGun(dt) {
    laser.visible = false; laserDot.visible = false;
    O.gunCd -= dt;
    if (!O.gun) return;
    const H = hands[1];
    if (!H.tracked || H.item || H.severedT > 0) return;
    const o = v1, d = v2;
    if (!aimRay(1, o, d)) return;
    const hit = world.raycast(o.x, o.y, o.z, d.x, d.y, d.z, 40);
    const t = hit ? hit.t : 40;
    const pos = laserGeo.attributes.position;
    pos.setXYZ(0, o.x, o.y, o.z); pos.setXYZ(1, o.x + d.x * t, o.y + d.y * t, o.z + d.z * t);
    pos.needsUpdate = true;
    laser.visible = true;
    laserDot.position.set(o.x + d.x * t, o.y + d.y * t, o.z + d.z * t); laserDot.visible = !!hit;
    H.fist = false;
    if (H.trigger > 0.6 && O.gunCd <= 0 && hit) {
      O.gunCd = 0.35;
      const at = laserDot.position.clone();
      if (O.gun === 'dummy') ctx.spawnDummyAt(at.add(new THREE.Vector3(0, 1.1, 0)));
      else { const it = SPAWN_LIST[O.itemIdx].make(at.add(new THREE.Vector3(0, 0.25, 0))); it.vel.set(0, 0, 0); }
      playSound('pop', 0.2); haptic(1, 0.35, 30);
    }
  }

  // Меню как предмет: жёстко закреплено на кисти левой руки и вращается вместе с ней
  const mBasis = new THREE.Matrix4(), mX = new THREE.Vector3(1, 0, 0), mY = new THREE.Vector3(0, 0, -1), mZ = new THREE.Vector3(0, 1, 0), mQ = new THREE.Quaternion();
  function updateMenu(dt, tips) {
    menu.group.visible = O.open;
    if (!O.open) return;
    const H = hands[0];
    if (!H.tracked || H.severedT > 0) { menu.group.visible = false; return; }
    mBasis.makeBasis(mX, mY, mZ);
    mQ.setFromRotationMatrix(mBasis);
    menu.group.quaternion.copy(H.quat).multiply(mQ);
    menu.group.position.set(0, 0.1, -0.1).applyQuaternion(H.quat).add(H.world);
    menu.group.scale.setScalar(Math.max(0.3, ctx.getScale()));
    menu.update(tips.filter((t) => t.h === 1).map((t) => t.p));
  }

  function updateFly(dt) {
    if (!O.fly) return;
    let any = false;
    v3.set(0, 0, 0);
    for (let h = 0; h < 2; h++) {
      const H = hands[h];
      if (!H.tracked || H.item || H.trigger < 0.5 || H.severedT > 0) continue;
      if (O.open && h === 0) continue;
      if (aimRay(h, v1, v2)) { v3.add(v2); any = true; }
    }
    if (!ctx.isXR() && ctx.keys) {
      if (ctx.keys.Space) { v3.add(Y); any = true; }
      if (ctx.keys.ControlLeft) { v3.addScaledVector(Y, -1); any = true; }
      if (ctx.keys.KeyW) { aimRay(1, v1, v2); v3.add(v2); any = true; }
    }
    if (any && v3.lengthSq() > 1e-4) {
      v3.normalize().multiplyScalar(O.flySpeed * Math.max(0.4, ctx.getScale()));
      V.lerp(v3, Math.min(1, dt * 3.5));
    } else V.multiplyScalar(Math.exp(-1.6 * dt));
  }

  /* ================================================================ */
  /* Главные точки входа                                               */
  /* ================================================================ */
  let xPrev = false;
  function preUpdate(dt) {
    S.time += dt;
    const H0 = hands[0];
    if (H0.btnA && !xPrev) { O.open = !O.open; if (O.open && O.tab === 3) refreshMaps(); playSound('click', 0.25); menu.dirty = true; }
    xPrev = H0.btnA;
    handleGrabs(dt);
    for (const it of S.items) if (it.held >= 0) updateHeld(it);   // форма предмета для физики берётся по свежей позе руки
    for (const H of hands) if (H.item) H.fist = false;
    updateFly(dt);
  }

  const tipList = [];
  function collectTips() {
    tipList.length = 0;
    for (let h = 0; h < 2; h++) {
      if (!hands[h].tracked || hands[h].severedT > 0) continue;
      tipList.push({ h, p: avatar.tipWorld(h, 'index', new THREE.Vector3()) });
    }
    return tipList;
  }

  function update(dt) {
    cam.update(dt);
    if (O.open && O.tab === 5 && cam.C.rec) { const s = Math.floor(cam.C.recTime); if (s !== camSec) { camSec = s; menu.dirty = true; } }
    // предметы
    for (const it of S.items.slice()) {
      if (it.dead) continue;
      if (it.pickGrace > 0) it.pickGrace -= dt;
      if (it.held >= 0) {
        updateHeld(it);
        if (it.def && it.held >= 0) updateTool(it, dt);
      } else if (!it.worn && !it.follow && !it.pinned) { handsPush(it); stepFree(it, dt); }
      if (it.key === 'backpack') updatePack(it, dt);
      if (it.key === 'dynamite') updateDynamite(it, dt);
      if (it.dead) continue;
      it.mesh.position.copy(it.pos);
      if (it.kind === 'ore' && it.held < 0 && it.sleep < 0.6) tryStoreOre(it);
    }
    const tips = collectTips();
    updateDeposits(dt);
    updateDoors(dt);
    updateRecyclers(dt, tips.map((t) => t.p));
    updateMenu(dt, tips);
    if (camPanel) {
      if (cam.C.rec) { const s = Math.floor(cam.C.recTime); if (s !== camSec2) { camSec2 = s; camPanel.dirty = true; } }
      const tp = tips.filter((t) => hands[t.h].item !== camItem && hands[t.h].squeeze < 0.5).map((t) => t.p);
      camPanel.update(tp);
    }
    updateGun(dt);
    updateParticles(dt);
    updateFlashes(dt);
  }

  function onMapReady({ map, mine, recyclers, nodeById, buttons }) {
    S.mine = mine;
    if (mine) {
      spawnDeposits(mine);
      lamp = new THREE.PointLight('#ffe3b8', 2.4, 16, 1.4);
      ctx.camera.add(lamp);
    }
    for (const r of recyclers) addRecycler(r);
    for (const o of map.objects) {
      if (o.type !== 'block' || !o.door) continue;
      const node = nodeById.get(o.id);
      if (!node) continue;
      const dr = { o, node, base: o.pos.slice(), move: o.door.move || [0, 3, 0], dur: Math.max(0.2, o.door.time || 1.5), t: o.door.open ? 1 : 0, dir: 0, deadly: o.door.deadly !== false, buttons: [] };
      for (const b of buttons) {
        if ((b.o.actions || []).some((a) => /Door$/.test(a.type) && a.target && a.target === o.name)) dr.buttons.push(b);
      }
      applyDoorPose(dr);
      setDoorButtons(dr, false);
      S.doors.push(dr);
    }
  }

  let lamp = null;
  function clearMap() {
    if (lamp) { ctx.camera.remove(lamp); lamp = null; }
    for (const d of S.deposits) { root.remove(d.node); ctx.toDisposeTree(d.node); }
    S.deposits = [];
    for (const r of S.recyclers) { root.remove(r.group); r.panel.dispose(); ctx.toDisposeTree(r.group); }
    S.recyclers = [];
    S.doors = [];
    S.mine = null;
    for (const it of S.items.slice()) if (it.held < 0 && !it.worn && it.key !== 'camera') removeItem(it);
    parts.length = 0;
  }

  return {
    preUpdate, update, onMapReady, clearMap, door, dropHand,
    flying: () => O.fly,
    state: S, owner: O, makeItem, burst, explode,
    camera: cam,
    requestCamera: () => spawnCamera(),
    cameraRender: () => cam.render([menu.group]),
  };
}
