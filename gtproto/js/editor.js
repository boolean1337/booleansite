import * as THREE from 'three';
import {
  Store, uid, clone, slug, TEXTURES, SURFACES, SOUNDS, BUTTON_STYLES, ACTION_TYPES,
  buildBlock, buildButton, buildGuiPanel, newMap, makeObject, playSound,
} from './common.js';

/* ================================================================== */
/* DOM-утилиты                                                         */
/* ================================================================== */
const $ = (id) => document.getElementById(id);
function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c !== null && c !== undefined) e.append(c.nodeType ? c : document.createTextNode(c));
  return e;
}
let toastT = 0;
function toast(msg) {
  const t = $('toast'); t.textContent = msg; t.style.display = 'block';
  clearTimeout(toastT); toastT = setTimeout(() => { t.style.display = 'none'; }, 2200);
}

/* ================================================================== */
/* Состояние                                                           */
/* ================================================================== */
let map = null;
let sel = null;
let mode = 'move';
let snap = 0.25;
let dirty = false;
let mapList = [];
const nodes = new Map();

const TYPE_LABEL = { block: 'блок', spawn: 'спавн', button: 'кнопка', gui: 'gui', maplist: 'карты', dummyspawn: 'манекен', mine: 'шахта', recycler: 'переработчик' };

/* ---- undo ---- */
let undoStack = [], redoStack = [], lastSnap = '', pending = false, commitT = 0;
const snapshot = () => JSON.stringify(map.objects);
function touch() {
  if (!pending) { undoStack.push(lastSnap); if (undoStack.length > 100) undoStack.shift(); redoStack = []; pending = true; }
  setDirty(true);
  clearTimeout(commitT); commitT = setTimeout(commit, 500);
}
function commit() { clearTimeout(commitT); lastSnap = snapshot(); pending = false; }
function undo() {
  commit();
  if (!undoStack.length) return;
  redoStack.push(snapshot());
  restore(undoStack.pop());
}
function redo() {
  commit();
  if (!redoStack.length) return;
  undoStack.push(snapshot());
  restore(redoStack.pop());
}
function restore(snap) {
  map.objects = JSON.parse(snap);
  lastSnap = snap; pending = false;
  if (sel && !getObj(sel)) sel = null;
  setDirty(true);
  rebuildAll(); refreshList(); refreshProps();
}
function setDirty(v) { dirty = v; document.title = (v ? '* ' : '') + 'Редактор карт'; }

const getObj = (id) => map.objects.find((o) => o.id === id);

/* ================================================================== */
/* Three.js вьюпорт                                                    */
/* ================================================================== */
const cv = $('cv');
const renderer = new THREE.WebGLRenderer({ canvas: cv, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(60, 1, 0.05, 800);
const root = new THREE.Group();
scene.add(root);
const grid = new THREE.GridHelper(120, 120, '#59626b', '#3a4148');
grid.material.transparent = true; grid.material.opacity = 0.5;
scene.add(grid);
const lightH = new THREE.HemisphereLight('#ffffff', '#6f7479', 2.4);
const lightS = new THREE.DirectionalLight('#ffffff', 2.2);
lightS.position.set(30, 60, 25);
scene.add(lightH, lightS);

const cam = { pos: new THREE.Vector3(9, 7, 12), yaw: 0.65, pitch: -0.4 };
const keys = {};
function applyCam() {
  camera.position.copy(cam.pos);
  camera.quaternion.setFromEuler(new THREE.Euler(cam.pitch, cam.yaw, 0, 'YXZ'));
}
function camForward() { return new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion); }

function resize() {
  const r = $('view').getBoundingClientRect();
  renderer.setSize(r.width, r.height, false);
  camera.aspect = r.width / Math.max(1, r.height);
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize);

/* ---- визуалы объектов ---- */
const D2R = Math.PI / 180;
function applyT(n, o) {
  n.position.set(o.pos[0], o.pos[1], o.pos[2]);
  n.rotation.set((o.rot[0] || 0) * D2R, (o.rot[1] || 0) * D2R, (o.rot[2] || 0) * D2R, 'XYZ');
}

function makeNode(o) {
  let n;
  switch (o.type) {
    case 'block': {
      n = buildBlock(THREE, o, map);
      if (o.visible === false) { n.material.transparent = true; n.material.opacity = 0.3; }
      if (o.collide === false) { n.material.transparent = true; n.material.opacity = Math.min(n.material.opacity, 0.6); }
      break;
    }
    case 'spawn': {
      n = new THREE.Group();
      const m = new THREE.MeshStandardMaterial({ color: '#7f9bb4', roughness: 0.7 });
      const disc = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.4, 0.04, 28), m);
      disc.position.y = 0.02;
      const arrow = new THREE.Mesh(new THREE.ConeGeometry(0.14, 0.34, 4), m);
      arrow.rotation.x = -Math.PI / 2; arrow.position.set(0, 0.06, -0.2);
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 1.6, 8), new THREE.MeshBasicMaterial({ color: '#7f9bb4', transparent: true, opacity: 0.4 }));
      post.position.y = 0.8;
      n.add(disc, arrow, post);
      applyT(n, o);
      break;
    }
    case 'button': { const b = buildButton(THREE, o); n = b.group; applyT(n, o); break; }
    case 'gui': { n = buildGuiPanel(THREE, o).group; applyT(n, o); n.visible = true; break; }
    case 'maplist': {
      const p = buildGuiPanel(THREE, { ...o, buttons: [{ label: 'Карта 1' }, { label: 'Карта 2' }, { label: 'Карта 3' }] });
      n = p.group; applyT(n, o); break;
    }
    case 'dummyspawn': {
      n = new THREE.Group();
      const m = new THREE.MeshStandardMaterial({ color: '#a2907c', transparent: true, opacity: 0.6, roughness: 1 });
      const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.2, 0.3, 4, 12), m);
      body.position.y = 0.55;
      const head = new THREE.Mesh(new THREE.SphereGeometry(0.14, 14, 10), m);
      head.position.y = 1.0;
      n.add(body, head);
      applyT(n, o);
      break;
    }
    case 'mine': {
      n = new THREE.Group();
      const m = new THREE.MeshStandardMaterial({ color: '#8a7f73', transparent: true, opacity: 0.55, roughness: 1 });
      const dome = new THREE.Mesh(new THREE.SphereGeometry(5.5, 18, 10, 0, Math.PI * 2, 0, Math.PI / 2), m);
      dome.position.y = 0;
      n.add(dome);
      applyT(n, o);
      break;
    }
    case 'recycler': {
      n = new THREE.Group();
      const m = new THREE.MeshStandardMaterial({ color: '#6c777b', roughness: 0.6 });
      const body = new THREE.Mesh(new THREE.BoxGeometry(1.78, 1.5, 1.27), m); body.position.y = 0.75;
      const fun = new THREE.Mesh(new THREE.ConeGeometry(0.7, 0.5, 4), m); fun.position.y = 1.75; fun.rotation.y = Math.PI / 4;
      const front = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.9, 0.06), new THREE.MeshStandardMaterial({ color: '#2d3438' })); front.position.set(0.25, 0.9, 0.66);
      n.add(body, fun, front);
      applyT(n, o);
      break;
    }
    default: n = new THREE.Group();
  }
  n.traverse((c) => { c.userData.objId = o.id; });
  return n;
}

function rebuildNode(o) {
  const old = nodes.get(o.id);
  if (old) { root.remove(old); old.traverse((c) => { if (c.geometry) c.geometry.dispose(); }); }
  const n = makeNode(o);
  root.add(n);
  nodes.set(o.id, n);
  if (o.id === sel) updateSelBox();
}

function rebuildAll() {
  for (const n of nodes.values()) { root.remove(n); n.traverse((c) => { if (c.geometry) c.geometry.dispose(); }); }
  nodes.clear();
  if (!map) return;
  for (const o of map.objects) rebuildNode(o);
  applyMapLook();
}

function applyMapLook() {
  scene.background = new THREE.Color(map.sky.bottom);
  scene.fog = new THREE.Fog(map.fog.color, map.fog.near, map.fog.far);
  lightH.color.set(map.sky.top);
  lightH.intensity = map.light.ambient * 2.3;
  lightS.intensity = map.light.sun * 2.3;
}

/* ---- выделение ---- */
let selBox = null;
function updateSelBox() {
  if (selBox) { scene.remove(selBox); selBox.dispose && selBox.dispose(); selBox = null; }
  const n = sel && nodes.get(sel);
  if (!n) return;
  selBox = new THREE.BoxHelper(n, '#e8edf1');
  selBox.material.depthTest = false; selBox.renderOrder = 998;
  scene.add(selBox);
}

function select(id) {
  sel = id;
  updateSelBox();
  refreshList(); refreshProps();
}

/* ================================================================== */
/* Гизмо                                                               */
/* ================================================================== */
const gizmo = new THREE.Group();
scene.add(gizmo);
gizmo.visible = false;
const AX = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)];
const AXCOL = ['#c26a63', '#7bab6e', '#6a8fc2'];

function buildGizmo() {
  while (gizmo.children.length) gizmo.remove(gizmo.children[0]);
  for (let k = 0; k < 3; k++) {
    const mat = new THREE.MeshBasicMaterial({ color: AXCOL[k], depthTest: false, transparent: true, opacity: 0.95 });
    const g = new THREE.Group();
    g.userData = { gizmo: true, mode, axis: k };
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), AX[k]);
    if (mode === 'rotate') {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(1, 0.035, 8, 48), mat);
      ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), AX[k]);
      g.add(ring);
    } else {
      const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 1, 8), mat);
      shaft.position.y = 0.5;
      const tip = mode === 'move' ? new THREE.Mesh(new THREE.ConeGeometry(0.1, 0.28, 12), mat) : new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.2, 0.2), mat);
      tip.position.y = mode === 'move' ? 1.14 : 1.05;
      const hit = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 1.3, 6), new THREE.MeshBasicMaterial({ visible: false }));
      hit.position.y = 0.65;
      g.add(shaft, tip, hit);
      g.quaternion.copy(q);
    }
    g.traverse((c) => { c.renderOrder = 1000; });
    gizmo.add(g);
  }
}

function updateGizmo() {
  const o = sel && getObj(sel);
  if (!o || !nodes.get(sel)) { gizmo.visible = false; return; }
  gizmo.visible = true;
  if (gizmo.userData.mode !== mode) { gizmo.userData.mode = mode; buildGizmo(); }
  gizmo.position.set(o.pos[0], o.pos[1], o.pos[2]);
  const s = camera.position.distanceTo(gizmo.position) * 0.14;
  gizmo.scale.setScalar(s);
  // для размера гизмо следует ориентации объекта; для остальных - мировые оси
  if (mode === 'scale') gizmo.quaternion.copy(nodes.get(sel).quaternion); else gizmo.quaternion.identity();
}

/* ---- перетаскивание ---- */
const ray = new THREE.Raycaster();
let drag = null;

function ndc(e) {
  const r = cv.getBoundingClientRect();
  return new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
}
function toScreen(v) {
  const p = v.clone().project(camera);
  const r = cv.getBoundingClientRect();
  return new THREE.Vector2((p.x * 0.5 + 0.5) * r.width, (-p.y * 0.5 + 0.5) * r.height);
}
const snapV = (v, step = snap) => (step > 0 ? Math.round(v / step) * step : v);
const r3 = (v) => Math.round(v * 1000) / 1000;

function pickGizmo(e) {
  if (!gizmo.visible) return null;
  ray.setFromCamera(ndc(e), camera);
  const hits = ray.intersectObjects(gizmo.children, true);
  for (const h of hits) { let n = h.object; while (n && !n.userData.gizmo) n = n.parent; if (n) return n.userData; }
  return null;
}

function pickObject(e) {
  ray.setFromCamera(ndc(e), camera);
  const hits = ray.intersectObjects([...nodes.values()], true);
  for (const h of hits) if (h.object.userData.objId && h.object.visible) return h.object.userData.objId;
  return null;
}

function startDrag(e, g) {
  const o = getObj(sel);
  const center = new THREE.Vector3(o.pos[0], o.pos[1], o.pos[2]);
  const axisW = g.mode === 'scale' ? AX[g.axis].clone().applyQuaternion(nodes.get(sel).quaternion) : AX[g.axis].clone();
  const sA = toScreen(center), sB = toScreen(center.clone().add(axisW));
  const dir = sB.clone().sub(sA);
  drag = {
    mode: g.mode, axis: g.axis, x0: e.clientX, y0: e.clientY, dir, len2: Math.max(1e-3, dir.lengthSq()),
    pos: o.pos.slice(), size: o.size ? o.size.slice() : null, rot: o.rot.slice(),
  };
  touch();
}

function doDrag(e) {
  const o = getObj(sel);
  const mx = e.clientX - drag.x0, my = e.clientY - drag.y0;
  if (drag.mode === 'move') {
    const f = (mx * drag.dir.x + my * drag.dir.y) / drag.len2;
    o.pos[drag.axis] = r3(snapV(drag.pos[drag.axis] + f));
  } else if (drag.mode === 'scale' && o.size) {
    const f = (mx * drag.dir.x + my * drag.dir.y) / drag.len2;
    o.size[drag.axis] = r3(Math.max(0.05, snapV(drag.size[drag.axis] + f * 2)));
  } else if (drag.mode === 'rotate') {
    o.rot[drag.axis] = r3(snapV(drag.rot[drag.axis] + (mx - my) * 0.5, snap > 0 ? 5 : 0));
  }
  rebuildNode(o);
  refreshPropValues();
}

/* ---- мышь ---- */
let look = null, pan = null, click0 = null;
cv.addEventListener('contextmenu', (e) => e.preventDefault());
cv.addEventListener('pointerdown', (e) => {
  cv.focus();
  cv.setPointerCapture(e.pointerId);
  if (e.button === 2) { look = { x: e.clientX, y: e.clientY }; return; }
  if (e.button === 1) { pan = { x: e.clientX, y: e.clientY }; e.preventDefault(); return; }
  if (e.button === 0) {
    const g = pickGizmo(e);
    if (g) { startDrag(e, g); return; }
    click0 = { x: e.clientX, y: e.clientY };
  }
});
cv.addEventListener('pointermove', (e) => {
  if (look) {
    cam.yaw -= (e.clientX - look.x) * 0.004;
    cam.pitch = Math.max(-1.55, Math.min(1.55, cam.pitch - (e.clientY - look.y) * 0.004));
    look.x = e.clientX; look.y = e.clientY;
  } else if (pan) {
    const dx = e.clientX - pan.x, dy = e.clientY - pan.y;
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion), up = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
    cam.pos.addScaledVector(right, -dx * 0.02).addScaledVector(up, dy * 0.02);
    pan.x = e.clientX; pan.y = e.clientY;
  } else if (drag) doDrag(e);
});
cv.addEventListener('pointerup', (e) => {
  if (e.button === 2) look = null;
  if (e.button === 1) pan = null;
  if (e.button === 0) {
    if (drag) { drag = null; commit(); refreshProps(); }
    else if (click0 && Math.hypot(e.clientX - click0.x, e.clientY - click0.y) < 5) select(pickObject(e));
    click0 = null;
  }
});
cv.addEventListener('wheel', (e) => {
  e.preventDefault();
  cam.pos.addScaledVector(camForward(), -Math.sign(e.deltaY) * 1.2 * (keys.ShiftLeft ? 4 : 1));
}, { passive: false });

/* ---- клавиатура ---- */
addEventListener('keydown', (e) => {
  const tag = (e.target.tagName || '').toLowerCase();
  const typing = tag === 'input' || tag === 'select' || tag === 'textarea';
  if (e.ctrlKey || e.metaKey) {
    if (e.code === 'KeyS') { e.preventDefault(); save(); return; }
    if (typing) return;
    if (e.code === 'KeyZ') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
    if (e.code === 'KeyY') { e.preventDefault(); redo(); return; }
    if (e.code === 'KeyD') { e.preventDefault(); duplicateSel(); return; }
    return;
  }
  if (typing) return;
  keys[e.code] = true;
  if (!look) {
    if (e.code === 'KeyW') setMode('move');
    else if (e.code === 'KeyE') setMode('rotate');
    else if (e.code === 'KeyR') setMode('scale');
  }
  if (e.code === 'Delete' || e.code === 'Backspace') deleteSel();
  if (e.code === 'KeyF') focusSel();
});
addEventListener('keyup', (e) => { keys[e.code] = false; });
addEventListener('blur', () => { for (const k in keys) keys[k] = false; });

function focusSel() {
  const o = sel && getObj(sel);
  if (!o) return;
  const c = new THREE.Vector3(o.pos[0], o.pos[1], o.pos[2]);
  const r = o.size ? Math.max(...o.size) : 1.5;
  cam.pos.copy(c).addScaledVector(camForward(), -(r * 1.8 + 3));
}

function setMode(m) {
  mode = m;
  for (const [id, mm] of [['mMove', 'move'], ['mRot', 'rotate'], ['mScale', 'scale']]) $(id).classList.toggle('on', mm === m);
}

/* ---- цикл ---- */
let lastT = performance.now();
function loop(t) {
  const dt = Math.min(0.05, (t - lastT) / 1000); lastT = t;
  if (look) {
    const sp = (keys.ShiftLeft ? 24 : 7) * dt;
    const f = camForward(), r = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
    if (keys.KeyW) cam.pos.addScaledVector(f, sp);
    if (keys.KeyS) cam.pos.addScaledVector(f, -sp);
    if (keys.KeyD) cam.pos.addScaledVector(r, sp);
    if (keys.KeyA) cam.pos.addScaledVector(r, -sp);
    if (keys.KeyE) cam.pos.y += sp;
    if (keys.KeyQ) cam.pos.y -= sp;
  }
  applyCam();
  camera.updateMatrixWorld();
  updateGizmo();
  if (selBox) selBox.update();
  renderer.render(scene, camera);
  requestAnimationFrame(loop);
}

/* ================================================================== */
/* Список объектов / добавление / удаление                             */
/* ================================================================== */
const ADD = [
  ['block', 'Блок'], ['plane', 'Плоскость'], ['spawn', 'Точка спавна'], ['button', 'Кнопка'],
  ['gui', 'GUI-панель'], ['maplist', 'Выбор карт'], ['dummyspawn', 'Спавн манекена'],
  ['mine', 'Шахта (пещера)'], ['recycler', 'Переработчик + магазин'],
];
for (const [t, label] of ADD) $('addGrid').append(el('button', { onclick: () => addObject(t) }, label));

function refreshList() {
  const box = $('objList');
  box.textContent = '';
  if (!map) return;
  for (const o of map.objects) {
    const hidden = o.visible === false;
    box.append(el('div', { class: 'item' + (o.id === sel ? ' sel' : '') + (hidden ? ' hid' : ''), onclick: () => select(o.id) },
      el('span', { class: 't' }, TYPE_LABEL[o.type] || o.type), el('span', { class: 'n' }, o.name || '(без имени)')));
  }
}

function placePoint() {
  const f = camForward();
  let p;
  if (f.y < -0.05) { const t = -camera.position.y / f.y; p = camera.position.clone().addScaledVector(f, Math.min(t, 40)); }
  else p = camera.position.clone().addScaledVector(f, 8);
  if (f.y < -0.05 && p.y < 0) p.y = 0;
  return p;
}

function addObject(type) {
  const p = placePoint();
  const o = makeObject(type, [snapV(p.x), snapV(p.y), snapV(p.z)]);
  if (!o) return;
  if (o.type === 'block') o.pos[1] = r3(o.pos[1] + o.size[1] / 2);
  if (type === 'button' || type === 'gui' || type === 'maplist') o.pos[1] = r3(Math.max(o.pos[1], 1.2));
  // уникальное имя
  const base = o.name; let i = 1;
  while (map.objects.some((x) => x.name === o.name)) o.name = base + ' ' + (++i);
  touch();
  map.objects.push(o);
  commit();
  rebuildNode(o);
  select(o.id);
}

function deleteSel() {
  if (!sel) return;
  touch();
  map.objects = map.objects.filter((o) => o.id !== sel);
  commit();
  const n = nodes.get(sel);
  if (n) { root.remove(n); nodes.delete(sel); }
  select(null);
}

function duplicateSel() {
  const o = sel && getObj(sel);
  if (!o) return;
  const c = clone(o);
  c.id = uid(o.type[0]);
  c.pos[0] = r3(c.pos[0] + (snap || 0.5));
  c.pos[2] = r3(c.pos[2] + (snap || 0.5));
  let name = o.name, i = 2;
  while (map.objects.some((x) => x.name === name + ' ' + i)) i++;
  c.name = name + ' ' + i;
  touch();
  map.objects.push(c);
  commit();
  rebuildNode(c);
  select(c.id);
}

/* ================================================================== */
/* Панель свойств                                                      */
/* ================================================================== */
let valueRefreshers = [];

function numInput(get, set, step = 0.1, min) {
  const i = el('input', { type: 'number', step });
  if (min !== undefined) i.min = min;
  const upd = () => { if (document.activeElement !== i) i.value = r3(get()); };
  i.value = r3(get());
  i.addEventListener('input', () => {
    const v = parseFloat(i.value);
    if (Number.isNaN(v)) return;
    touch(); set(v); afterEdit();
  });
  valueRefreshers.push(upd);
  return i;
}
function vec3(label, arr, step, min, after) {
  const w = el('div', { class: 'vec' });
  for (let k = 0; k < 3; k++) w.append(numInput(() => arr[k], (v) => { arr[k] = v; }, step, min));
  return row(label, w);
}
function vec2(label, arr, step, min) {
  const w = el('div', { class: 'vec2' });
  for (let k = 0; k < 2; k++) w.append(numInput(() => arr[k], (v) => { arr[k] = v; }, step, min));
  return row(label, w);
}
function row(label, ctl) { return el('div', { class: 'row' }, el('label', {}, label), ctl); }
function textRow(label, obj, key, after) {
  const i = el('input', { type: 'text', value: obj[key] || '' });
  i.addEventListener('input', () => { touch(); obj[key] = i.value; afterEdit(); if (after) after(); });
  return row(label, i);
}
function colorRow(label, obj, key) {
  const i = el('input', { type: 'color', value: obj[key] || '#ffffff' });
  i.addEventListener('input', () => { touch(); obj[key] = i.value; afterEdit(); });
  return row(label, i);
}
function selectRow(label, obj, key, options, after) {
  const s = el('select');
  for (const op of options) { const [v, t] = Array.isArray(op) ? op : [op, op]; s.append(el('option', { value: v }, t)); }
  s.value = obj[key] ?? options[0]?.[0] ?? options[0];
  s.addEventListener('change', () => { touch(); obj[key] = s.value; afterEdit(); if (after) after(); });
  return row(label, s);
}
function checkRow(label, obj, key, def = true, after) {
  const c = el('input', { type: 'checkbox' });
  c.checked = obj[key] === undefined ? def : !!obj[key];
  c.addEventListener('change', () => { touch(); obj[key] = c.checked; afterEdit(); if (after) after(); });
  return row(label, c);
}

function afterEdit() {
  const o = sel && getObj(sel);
  if (o) rebuildNode(o);
  refreshListNames();
}
function refreshListNames() {
  const items = $('objList').children;
  map.objects.forEach((o, i) => { if (items[i]) { items[i].querySelector('.n').textContent = o.name || '(без имени)'; items[i].classList.toggle('hid', o.visible === false); } });
}
function refreshPropValues() { valueRefreshers.forEach((f) => f()); }

/* ---- действия кнопок ---- */
const TARGET_KINDS = {
  toggle: ['block', 'button', 'gui', 'maplist'], show: ['block', 'button', 'gui', 'maplist'], hide: ['block', 'button', 'gui', 'maplist'],
  setColor: ['block'], openGui: ['gui', 'maplist'], closeGui: ['gui', 'maplist'], toggleGui: ['gui', 'maplist'],
  spawnDummy: ['dummyspawn'], teleport: ['spawn'],
  toggleDoor: ['door'], openDoor: ['door'], closeDoor: ['door'],
};

function targetOptions(type) {
  const kinds = TARGET_KINDS[type] || [];
  if (kinds[0] === 'door') return [...new Set(map.objects.filter((o) => o.type === 'block' && o.door && o.name).map((o) => o.name))];
  const names = [...new Set(map.objects.filter((o) => kinds.includes(o.type) && o.name).map((o) => o.name))];
  return names;
}

function actionsEditor(list, rerender) {
  const box = el('div');
  list.forEach((a, i) => {
    const info = ACTION_TYPES.find((t) => t[0] === a.type) || ACTION_TYPES[0];
    const kind = info[2];
    const typeSel = el('select');
    ACTION_TYPES.forEach(([v, t]) => typeSel.append(el('option', { value: v }, t)));
    typeSel.value = a.type;
    typeSel.addEventListener('change', () => { touch(); a.type = typeSel.value; delete a.target; delete a.value; if (a.type === 'sound') a.value = 'click'; rerender(); });
    const del = el('button', { class: 'small danger', title: 'Удалить', onclick: () => { touch(); list.splice(i, 1); rerender(); } }, 'x');

    let extra = null;
    if (kind === 'value') {
      extra = el('select');
      SOUNDS.forEach((s) => extra.append(el('option', { value: s }, s)));
      extra.value = a.value || 'click';
      extra.addEventListener('change', () => { touch(); a.value = extra.value; if (a.value !== 'none') playSound(a.value); });
    } else if (kind === 'map') {
      extra = el('select');
      mapList.forEach((m) => extra.append(el('option', { value: m.id }, m.name)));
      extra.value = a.value || (mapList[0] && mapList[0].id) || '';
      if (!a.value && mapList[0]) a.value = mapList[0].id;
      extra.addEventListener('change', () => { touch(); a.value = extra.value; });
    } else if (kind.startsWith('target')) {
      extra = el('select');
      if (kind.endsWith('?')) extra.append(el('option', { value: '' }, '(любой)'));
      const names = targetOptions(a.type);
      names.forEach((n) => extra.append(el('option', { value: n }, n)));
      if (a.target && !names.includes(a.target)) extra.append(el('option', { value: a.target }, a.target + ' (нет)'));
      extra.value = a.target || (kind.endsWith('?') ? '' : names[0] || '');
      if (!a.target && !kind.endsWith('?') && names[0]) a.target = names[0];
      extra.addEventListener('change', () => { touch(); a.target = extra.value; });
    }
    const r = el('div', { class: 'r' + (extra || kind === 'target+color' ? '' : ' one') }, typeSel, extra || '', extra ? del : del);
    if (!extra) r.className = 'r one';
    const wrap = el('div', { class: 'act' }, r);
    if (kind === 'target+color') {
      const c = el('input', { type: 'color', value: a.value || '#ffffff' });
      c.addEventListener('input', () => { touch(); a.value = c.value; });
      wrap.append(el('div', { class: 'inl' }, 'Цвет', c));
    }
    box.append(wrap);
  });
  box.append(el('button', { class: 'small', onclick: () => { touch(); list.push({ type: 'sound', value: 'click' }); rerender(); } }, '+ Действие'));
  return box;
}

/* ---- сборка панели ---- */
function refreshProps() {
  const box = $('props');
  box.textContent = '';
  valueRefreshers = [];
  const o = sel && map && getObj(sel);
  if (!o) { box.append(el('div', { class: 'sect hint' }, 'Ничего не выбрано. Кликни по объекту или добавь новый слева.')); return; }

  const s = el('div', { class: 'sect' });
  s.append(textRow('Имя', o, 'name'));
  box.append(s);

  const t = el('div', { class: 'sect' });
  t.append(vec3('Позиция', o.pos, 0.1));
  if (o.type !== 'spawn' || true) t.append(vec3(o.type === 'spawn' ? 'Поворот' : 'Поворот', o.rot, 5));
  if (o.type === 'block') t.append(vec3('Размер', o.size, 0.1, 0.01));
  box.append(t);

  const rerender = () => { refreshProps(); afterEdit(); };

  if (o.type === 'block') {
    const m = el('div', { class: 'sect' });
    m.append(colorRow('Цвет', o, 'color'));
    const texOpts = [['none', 'без текстуры'], ...TEXTURES.map((x) => [x, x]), ...Object.keys(map.textures || {}).map((x) => [x, x + ' (своя)'])];
    m.append(selectRow('Текстура', o, 'texture', texOpts));
    m.append(selectRow('Разметка', o, 'mapping', [['slice', 'Нарезка (копия на каждый кусок)'], ['stretch', 'Растянуть на грань']]));
    m.append(numRow('Размер куска', o, 'tile', 0.25, 0.05));
    m.append(vec2('Сдвиг UV', o.uvOffset || (o.uvOffset = [0, 0]), 0.05));
    m.append(selectRow('Поверхность', o, 'surface', SURFACES));
    m.append(checkRow('Видим', o, 'visible', true));
    m.append(checkRow('Столкновения', o, 'collide', true));
    box.append(m);

    const d = el('div', { class: 'sect' });
    d.append(el('div', { class: 'hint' }, 'Деформация: сужение верха (1 = как низ, 0.1 = почти остриё) и сдвиг верха в метрах. Так делаются клинья и наклонные стены.'));
    d.append(vec2('Сужение X/Z', o.taper || (o.taper = [1, 1]), 0.05, 0.05));
    d.append(vec2('Сдвиг верха', o.shear || (o.shear = [0, 0]), 0.1));
    box.append(d);

    const dr = el('div', { class: 'sect' });
    const dc = el('input', { type: 'checkbox' });
    dc.checked = !!o.door;
    dc.addEventListener('change', () => { touch(); if (dc.checked) o.door = { move: [0, 3, 0], time: 1.5, open: false, deadly: true }; else delete o.door; rerender(); });
    dr.append(row('Дверь', dc));
    if (o.door) {
      dr.append(el('div', { class: 'hint' }, 'Кнопка с действием "Открыть/закрыть дверь" и именем этого блока двигает его. Кнопка красная пока дверь движется, зелёная когда стоит. Закрываясь, дверь калечит и убивает.'));
      dr.append(vec3('Смещение открытой', o.door.move, 0.1));
      dr.append(numRow('Время хода, с', o.door, 'time', 0.1, 0.2));
      dr.append(checkRow('Открыта в начале', o.door, 'open', false));
      dr.append(checkRow('Опасна (калечит)', o.door, 'deadly', true));
    }
    box.append(dr);
  }

  if (o.type === 'mine') {
    const m = el('div', { class: 'sect' });
    m.append(el('div', { class: 'hint' }, 'Процедурная пещера в координатах карты (центр у входа в 0,0,0). Одинаковый seed - одинаковая шахта. Залежи: золото, сапфиры, алмазы, изумруды по зонам. Ставь рядом "Переработчик".'));
    m.append(numRow('Seed', o, 'seed', 1, 1));
    box.append(m);
  }
  if (o.type === 'recycler') {
    box.append(el('div', { class: 'sect hint' }, 'Руда в воронку превращается в монеты. На экране спереди за монеты покупаются предметы. Поворот Y - куда смотрит экран.'));
  }

  if (o.type === 'button') {
    const m = el('div', { class: 'sect' });
    m.append(selectRow('Вид', o, 'style', BUTTON_STYLES));
    m.append(colorRow('Цвет', o, 'color'));
    m.append(textRow('Подпись', o, 'label'));
    m.append(selectRow('Звук', o, 'sound', SOUNDS, () => { if (o.sound !== 'none') playSound(o.sound); }));
    m.append(checkRow('Видима', o, 'visible', true));
    box.append(m);
    const a = el('div', { class: 'sect' });
    a.append(el('div', { class: 'hint' }, 'Когда нажата - выполнить по порядку. Одинаковые имена объектов работают как группа.'));
    o.actions = o.actions || [];
    a.append(actionsEditor(o.actions, rerender));
    box.append(a);
  }

  if (o.type === 'gui') {
    const m = el('div', { class: 'sect' });
    m.append(textRow('Заголовок', o, 'title'));
    const ta = el('input', { type: 'text', value: o.text || '' });
    ta.addEventListener('input', () => { touch(); o.text = ta.value; afterEdit(); });
    m.append(row('Текст', ta));
    m.append(numRow('Ширина', o, 'w', 0.1, 0.4));
    m.append(checkRow('Открыта', o, 'visible', true));
    box.append(m);
    const b = el('div', { class: 'sect' });
    b.append(el('div', { class: 'hint' }, 'Кнопки панели. Открывать и закрывать панель можно действиями других кнопок.'));
    o.buttons = o.buttons || [];
    o.buttons.forEach((bt, i) => {
      const g = el('div', { class: 'gbtn' });
      const lab = el('input', { type: 'text', value: bt.label || '' });
      lab.addEventListener('input', () => { touch(); bt.label = lab.value; afterEdit(); });
      g.append(el('div', { class: 'inl' }, lab, el('button', { class: 'small danger', onclick: () => { touch(); o.buttons.splice(i, 1); rerender(); } }, 'x')));
      bt.actions = bt.actions || [];
      g.append(actionsEditor(bt.actions, rerender));
      b.append(g);
    });
    b.append(el('button', { class: 'small', onclick: () => { touch(); o.buttons.push({ label: 'Кнопка', actions: [] }); rerender(); } }, '+ Кнопка'));
    box.append(b);
  }

  if (o.type === 'maplist') {
    const m = el('div', { class: 'sect' });
    m.append(el('div', { class: 'hint' }, 'Панель сама показывает кнопку для каждой карты (кроме лобби) из сохранённых.'));
    m.append(textRow('Заголовок', o, 'title'));
    const ta = el('input', { type: 'text', value: o.text || '' });
    ta.addEventListener('input', () => { touch(); o.text = ta.value; afterEdit(); });
    m.append(row('Текст', ta));
    m.append(numRow('Ширина', o, 'w', 0.1, 0.4));
    box.append(m);
  }

  if (o.type === 'spawn') {
    box.append(el('div', { class: 'sect hint' }, 'Позиция - точка на полу. Если спавнов несколько, выбирается случайный. Поворот Y задаёт взгляд на ПК.'));
  }
  if (o.type === 'dummyspawn') {
    box.append(el('div', { class: 'sect hint' }, 'Сюда кнопка с действием "Создать манекен" ставит манекена. Позиция - точка на полу.'));
  }

  const f = el('div', { class: 'sect inl' },
    el('button', { onclick: duplicateSel }, 'Копия'),
    el('button', { class: 'danger', onclick: deleteSel }, 'Удалить'),
    el('button', { onclick: focusSel }, 'Найти'));
  box.append(f);
}

function numRow(label, obj, key, step, min) {
  return row(label, numInput(() => (obj[key] ?? 1), (v) => { obj[key] = v; }, step, min));
}

/* ================================================================== */
/* Параметры карты                                                     */
/* ================================================================== */
function refreshMapProps() {
  const b = $('mapBody');
  b.textContent = '';
  if (!map) return;
  const nameIn = el('input', { type: 'text', value: map.name });
  nameIn.addEventListener('input', () => { map.name = nameIn.value; setDirty(true); });
  nameIn.addEventListener('change', () => refreshMapSelect());
  b.append(row('Название', nameIn));
  const sky = (key, label) => {
    const c = el('input', { type: 'color', value: map.sky[key] });
    c.addEventListener('input', () => { map.sky[key] = c.value; if (key === 'bottom') { map.fog.color = c.value; } setDirty(true); applyMapLook(); });
    return row(label, c);
  };
  b.append(sky('top', 'Небо сверху'), sky('bottom', 'Небо/туман'));
  const nm = (label, getv, setv, step, min) => row(label, numInput(getv, (v) => { setv(v); setDirty(true); applyMapLook(); }, step, min));
  b.append(nm('Туман от', () => map.fog.near, (v) => { map.fog.near = v; }, 5, 0));
  b.append(nm('Туман до', () => map.fog.far, (v) => { map.fog.far = v; }, 10, 1));
  b.append(nm('Свет', () => map.light.ambient, (v) => { map.light.ambient = v; }, 0.1, 0));
  b.append(nm('Солнце', () => map.light.sun, (v) => { map.light.sun = v; }, 0.1, 0));
  b.append(nm('Дно (респавн)', () => map.killY, (v) => { map.killY = v; }, 5));

  b.append(el('div', { class: 'hint' }, 'Свои текстуры:'));
  const names = Object.keys(map.textures || {});
  names.forEach((n) => b.append(el('div', { class: 'tex' }, el('span', {}, n), el('button', { class: 'small danger', onclick: () => { delete map.textures[n]; setDirty(true); rebuildAll(); refreshMapProps(); refreshProps(); } }, 'x'))));
  const file = el('input', { type: 'file', accept: 'image/*', hidden: true });
  file.addEventListener('change', async () => {
    const f = file.files[0]; if (!f) return;
    const name = slug(f.name.replace(/\.[^.]+$/, '')) || 'tex';
    const url = await shrinkImage(f, 512);
    map.textures = map.textures || {};
    map.textures[name] = url;
    setDirty(true); rebuildAll(); refreshMapProps(); refreshProps();
    toast('Текстура добавлена: ' + name);
  });
  b.append(file, el('button', { class: 'small', onclick: () => file.click() }, '+ Загрузить картинку'));
}

function shrinkImage(file, max) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.width * k)); c.height = Math.max(1, Math.round(img.height * k));
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      res(c.toDataURL('image/png'));
    };
    img.onerror = rej;
    img.src = URL.createObjectURL(file);
  });
}

/* ================================================================== */
/* Карты: список, загрузка, сохранение                                 */
/* ================================================================== */
async function refreshMapSelect() {
  mapList = await Store.list();
  const s = $('mapSel');
  s.textContent = '';
  mapList.forEach((m) => s.append(el('option', { value: m.id }, (m.lobby ? '[лобби] ' : '') + (map && m.id === map.id ? map.name : m.name))));
  if (map) s.value = map.id;
  $('bDel').disabled = !map || !!map.lobby;
}

async function openMap(id) {
  if (dirty && !confirm('Есть несохранённые изменения. Отбросить?')) { $('mapSel').value = map.id; return; }
  const m = await Store.get(id);
  if (!m) { toast('Карта не найдена'); return; }
  map = m;
  map.textures = map.textures || {};
  map.light = map.light || { ambient: 0.85, sun: 0.9 };
  map.fog = map.fog || { color: map.sky.bottom, near: 30, far: 140 };
  if (map.killY === undefined) map.killY = -40;
  sel = null; undoStack = []; redoStack = [];
  lastSnap = snapshot(); pending = false;
  setDirty(false);
  rebuildAll(); updateSelBox(); refreshList(); refreshProps(); refreshMapProps();
  await refreshMapSelect();
  const first = map.objects.find((o) => o.type === 'spawn');
  if (first) { cam.pos.set(first.pos[0] + 8, first.pos[1] + 7, first.pos[2] + 10); cam.yaw = 0.65; cam.pitch = -0.4; }
}

async function save() {
  if (!map) return;
  commit();
  try {
    await Store.save(map);
    setDirty(false);
    await refreshMapSelect();
    toast('Сохранено: ' + map.name);
  } catch (e) { toast('Ошибка сохранения: ' + e.message); }
}

async function newMapPrompt() {
  const name = prompt('Название новой карты:', 'Новая карта');
  if (!name) return;
  if (dirty && !confirm('Есть несохранённые изменения. Отбросить?')) return;
  const m = newMap(name);
  m.objects.push(
    { id: uid('b'), type: 'block', name: 'Floor', pos: [0, -0.25, 0], rot: [0, 0, 0], size: [30, 0.5, 30], color: '#ffffff', texture: 'concrete', mapping: 'slice', tile: 2, surface: 'normal', collide: true, visible: true, taper: [1, 1], shear: [0, 0] },
    { id: uid('s'), type: 'spawn', name: 'Spawn', pos: [0, 0.05, 0], rot: [0, 0, 0] },
    { id: uid('t'), type: 'button', name: 'To lobby', pos: [2, 1.0, 0], rot: [-90, 0, 0], style: 'round', color: '#5b5f64', sound: 'click', label: 'Лобби', actions: [{ type: 'loadLobby' }] },
  );
  await Store.save(m);
  dirty = false;
  await refreshMapSelect();
  await openMap(m.id);
}

async function copyMap() {
  if (!map) return;
  const c = clone(map);
  c.id = slug(map.name) + '-' + Math.random().toString(36).slice(2, 5);
  c.name = map.name + ' копия';
  c.lobby = false;
  await Store.save(c);
  dirty = false;
  await refreshMapSelect();
  await openMap(c.id);
  toast('Создана копия');
}

async function deleteMap() {
  if (!map || map.lobby) return;
  if (!confirm('Удалить карту "' + map.name + '"?')) return;
  await Store.remove(map.id);
  dirty = false; map = null;
  const lid = await Store.lobbyId();
  await refreshMapSelect();
  await openMap(lid);
}

function exportMap() {
  commit();
  const a = el('a', { href: URL.createObjectURL(new Blob([JSON.stringify(map, null, 1)], { type: 'application/json' })), download: slug(map.name) + '.json' });
  document.body.append(a); a.click(); a.remove();
}

async function importMap(file) {
  try {
    const m = JSON.parse(await file.text());
    if (!m.objects || !m.sky) throw new Error('это не карта');
    const exists = mapList.some((x) => x.id === m.id);
    if (exists && !confirm('Карта с id "' + m.id + '" уже есть. Заменить? (Отмена - сохранить как новую)')) {
      m.id = slug(m.name || 'map') + '-' + Math.random().toString(36).slice(2, 5); m.lobby = false;
    }
    await Store.save(m);
    dirty = false;
    await refreshMapSelect();
    await openMap(m.id);
    toast('Импортировано: ' + m.name);
  } catch (e) { toast('Ошибка импорта: ' + e.message); }
}

/* ================================================================== */
/* Верхняя панель                                                      */
/* ================================================================== */
$('mapSel').addEventListener('change', (e) => openMap(e.target.value));
$('bNew').onclick = newMapPrompt;
$('bCopy').onclick = copyMap;
$('bDel').onclick = deleteMap;
$('bSave').onclick = save;
$('bExp').onclick = exportMap;
$('bImp').onclick = () => $('fileImp').click();
$('fileImp').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) importMap(f); });
$('bPlay').onclick = async () => { await save(); window.open('index.html?map=' + encodeURIComponent(map.id), '_blank'); };
$('mMove').onclick = () => setMode('move');
$('mRot').onclick = () => setMode('rotate');
$('mScale').onclick = () => setMode('scale');
$('snapSel').addEventListener('change', (e) => { snap = parseFloat(e.target.value); });
$('bUndo').onclick = undo;
$('bRedo').onclick = redo;
addEventListener('beforeunload', (e) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } });

/* ================================================================== */
/* Старт                                                               */
/* ================================================================== */
(async function boot() {
  resize();
  await Store.init();
  await refreshMapSelect();
  const lid = await Store.lobbyId();
  await openMap(lid || mapList[0].id);
  $('status').textContent += '   Хранилище: ' + (Store.mode === 'server' ? 'папка maps/ (server.js)' : 'браузер (IndexedDB)');
  requestAnimationFrame(loop);
})();

window.__ed = { get map() { return map; }, select, addObject, save };
