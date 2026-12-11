// Общий модуль для игры и редактора:
// формат карт, хранилище (сервер или IndexedDB), текстуры, звуки,
// построение мешей блоков / кнопок / GUI-панелей, карты по умолчанию.

const D2R = Math.PI / 180;

/* ------------------------------------------------------------------ */
/* Утилиты                                                             */
/* ------------------------------------------------------------------ */

export function uid(prefix = 'o') {
  return prefix + '_' + Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-3);
}

export const clone = (x) => JSON.parse(JSON.stringify(x));

export function slug(name) {
  return String(name).toLowerCase().trim().replace(/[^a-z0-9а-яё]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'map';
}

/* ------------------------------------------------------------------ */
/* Справочники                                                         */
/* ------------------------------------------------------------------ */

export const TEXTURES = ['plain', 'concrete', 'brick', 'planks', 'tiles', 'grass', 'dirt', 'metal', 'checker', 'sand', 'rock'];
export const SURFACES = [
  ['normal', 'Обычная'],
  ['slippery', 'Скользкая'],
  ['bouncy', 'Прыгучая'],
];
export const SOUNDS = ['click', 'beep', 'pop', 'chime', 'thud', 'buzz', 'hit', 'boom', 'coin', 'none'];
export const BUTTON_STYLES = [['round', 'Круглая'], ['square', 'Квадратная'], ['big', 'Большая']];
export const ACTION_TYPES = [
  ['sound', 'Проиграть звук', 'value'],
  ['toggle', 'Переключить объект', 'target'],
  ['show', 'Показать объект', 'target'],
  ['hide', 'Скрыть объект', 'target'],
  ['setColor', 'Покрасить блок', 'target+color'],
  ['openGui', 'Открыть GUI', 'target'],
  ['closeGui', 'Закрыть GUI', 'target'],
  ['toggleGui', 'Переключить GUI', 'target'],
  ['spawnDummy', 'Создать манекен', 'target?'],
  ['clearDummies', 'Убрать всех манекенов', ''],
  ['teleport', 'Телепорт на спавн', 'target?'],
  ['loadMap', 'Загрузить карту', 'map'],
  ['loadLobby', 'Вернуться в лобби', ''],
  ['toggleDoor', 'Открыть/закрыть дверь', 'target'],
  ['openDoor', 'Открыть дверь', 'target'],
  ['closeDoor', 'Закрыть дверь', 'target'],
];

/* ------------------------------------------------------------------ */
/* Хранилище карт                                                      */
/* ------------------------------------------------------------------ */
// Если рядом запущен server.js, карты лежат в папке maps/ и доступны
// и редактору, и игре на другом устройстве (Quest). Иначе - IndexedDB браузера.

let mode = null;
let dbPromise = null;

function idb() {
  if (!dbPromise) {
    dbPromise = new Promise((res, rej) => {
      const r = indexedDB.open('gtproto', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('maps', { keyPath: 'id' });
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  return dbPromise;
}
function idbTx(store, fn, write) {
  return idb().then((db) => new Promise((res, rej) => {
    const tx = db.transaction(store, write ? 'readwrite' : 'readonly');
    const out = fn(tx.objectStore(store));
    tx.oncomplete = () => res(out && 'result' in out ? out.result : undefined);
    tx.onerror = () => rej(tx.error);
  }));
}

export const Store = {
  get mode() { return mode; },

  async init() {
    if (mode) return mode;
    try {
      const r = await fetch('api/maps', { cache: 'no-store' });
      const ct = r.headers.get('content-type') || '';
      if (r.ok && ct.includes('json')) mode = 'server';
    } catch (e) { /* нет сервера */ }
    if (!mode) mode = 'idb';
    const list = await this.list();
    if (!list.some((m) => m.lobby)) {
      for (const m of defaultMaps()) await this.save(m);
    } else {
      try { await this.migrate(list); } catch (e) { console.warn('migrate', e); }
    }
    return mode;
  },

  // Дописывает новые стандартные карты и дополнения лобби в уже сохранённые данные
  async migrate(list) {
    const defs = defaultMaps();
    if (!list.some((m) => m.name === 'Mine')) await this.save(defs.find((m) => m.name === 'Mine'));
    const lobby = list.find((m) => m.lobby);
    const lm = lobby && await this.get(lobby.id);
    if (!lm) return;
    const have = new Set(lm.objects.map((o) => o.type + ':' + o.name));
    let changed = false;
    for (const o of defs.find((m) => m.lobby).objects) {
      if (o.addon && !have.has(o.type + ':' + o.name)) { lm.objects.push(o); changed = true; }
    }
    if (changed) await this.save(lm);
  },

  async list() {
    if (mode === 'server') {
      const r = await fetch('api/maps', { cache: 'no-store' });
      return r.json();
    }
    const all = await idbTx('maps', (s) => s.getAll());
    return all.map((m) => ({ id: m.id, name: m.name, lobby: !!m.lobby, updated: m.updated || 0 }))
      .sort((a, b) => (b.lobby - a.lobby) || a.name.localeCompare(b.name));
  },

  async get(id) {
    if (mode === 'server') {
      const r = await fetch('api/maps/' + encodeURIComponent(id), { cache: 'no-store' });
      if (!r.ok) return null;
      return r.json();
    }
    return (await idbTx('maps', (s) => s.get(id))) || null;
  },

  async save(map) {
    map.updated = Date.now();
    if (mode === 'server') {
      const r = await fetch('api/maps/' + encodeURIComponent(map.id), {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(map),
      });
      if (!r.ok) throw new Error('save failed: ' + r.status);
      return;
    }
    await idbTx('maps', (s) => s.put(map), true);
  },

  async remove(id) {
    if (mode === 'server') {
      await fetch('api/maps/' + encodeURIComponent(id), { method: 'DELETE' });
      return;
    }
    await idbTx('maps', (s) => s.delete(id), true);
  },

  async lobbyId() {
    const l = (await this.list()).find((m) => m.lobby);
    return l ? l.id : null;
  },
};

/* ------------------------------------------------------------------ */
/* Звуки (синтез, без файлов)                                          */
/* ------------------------------------------------------------------ */

let actx = null;
const getCtx = () => (actx = actx || new (window.AudioContext || window.webkitAudioContext)());
// общий выход: всё идёт через master, чтобы звук можно было писать вместе с видео
let master = null, tapDest = null;
const getOut = () => {
  const c = getCtx();
  if (!master) { master = c.createGain(); master.gain.value = 1; master.connect(c.destination); if (tapDest) master.connect(tapDest); }
  return master;
};
// поток со звуком игры (для MediaRecorder); null, если нет Web Audio
export function audioTapStream() {
  try {
    const c = getCtx();
    if (c.state === 'suspended') c.resume();
    if (!tapDest) { tapDest = c.createMediaStreamDestination(); getOut().connect(tapDest); }
    return tapDest.stream;
  } catch (e) { return null; }
}
// микрофон в запись (не в динамики). Возвращает функцию отключения.
export async function attachMicToTap(stream) {
  const c = getCtx();
  audioTapStream();
  const src = c.createMediaStreamSource(stream);
  src.connect(tapDest);
  return () => { try { src.disconnect(); stream.getTracks().forEach((t) => t.stop()); } catch (e) { /* уже */ } };
}

// map.sounds = { имя: dataURL } - свои звуки карты. Имя встроенного звука (boom, coin, hit...)
// заменяет его по всей игре. map.ambient = { name, volume } - фоновый луп.
const customBuf = new Map();
let customKey = '';
let ambientNode = null;
export function setMapSounds(map) {
  const sounds = (map && map.sounds) || {};
  const key = Object.keys(sounds).map((k) => k + sounds[k].length).join('|');
  if (key !== customKey) {
    customKey = key; customBuf.clear();
    for (const [name, url] of Object.entries(sounds)) {
      try {
        const bin = atob(url.slice(url.indexOf(',') + 1));
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const done = (buf) => { customBuf.set(name, buf); if (map.ambient && map.ambient.name === name) startAmbient(map.ambient); };
        const p = getCtx().decodeAudioData(bytes.buffer, done, () => {});
        if (p && p.catch) p.catch(() => {});
      } catch (e) { /* битый файл */ }
    }
  }
  startAmbient(map && map.ambient);
}
export function startAmbient(a) {
  try { if (ambientNode) { ambientNode.src.stop(); ambientNode = null; } } catch (e) { /* уже остановлен */ }
  if (!a || !a.name || a.name === 'none' || !customBuf.has(a.name)) return;
  const ctx = getCtx();
  if (ctx.state === 'suspended') ctx.resume();
  const src = ctx.createBufferSource(); src.buffer = customBuf.get(a.name); src.loop = true;
  const g = ctx.createGain(); g.gain.value = Math.max(0, Math.min(1, a.volume ?? 0.4));
  src.connect(g); g.connect(getOut()); src.start();
  ambientNode = { src };
}
export function hasCustomSound(name) { return customBuf.has(name); }

export function playSound(name, volume = 0.25) {
  if (!name || name === 'none') return;
  try {
    actx = getCtx();
    if (actx.state === 'suspended') actx.resume();
    if (customBuf.has(name)) {
      const src = actx.createBufferSource(); src.buffer = customBuf.get(name);
      const g = actx.createGain(); g.gain.value = Math.min(1, volume * 3);
      src.connect(g); g.connect(agetOut()); src.start();
      return;
    }
    const t = actx.currentTime;
    const g = actx.createGain();
    g.connect(agetOut());
    const tone = (type, f0, f1, dur, vol = 1, delay = 0) => {
      const o = actx.createOscillator();
      const gg = actx.createGain();
      o.type = type;
      o.frequency.setValueAtTime(f0, t + delay);
      if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + delay + dur);
      gg.gain.setValueAtTime(0.0001, t + delay);
      gg.gain.exponentialRampToValueAtTime(volume * vol, t + delay + 0.008);
      gg.gain.exponentialRampToValueAtTime(0.0001, t + delay + dur);
      o.connect(gg); gg.connect(agetOut());
      o.start(t + delay); o.stop(t + delay + dur + 0.02);
    };
    switch (name) {
      case 'click': tone('square', 700, 320, 0.06, 0.6); break;
      case 'beep': tone('sine', 880, 880, 0.14); break;
      case 'pop': tone('sine', 520, 140, 0.11); break;
      case 'chime': tone('sine', 660, 660, 0.35, 0.8); tone('sine', 990, 990, 0.4, 0.6, 0.09); break;
      case 'thud': tone('sine', 130, 45, 0.18, 1.2); break;
      case 'buzz': tone('sawtooth', 130, 110, 0.22, 0.6); break;
      case 'hit': tone('square', 240, 80, 0.08, 0.9); tone('sine', 120, 60, 0.12, 0.8); break;
      case 'boom': tone('sawtooth', 95, 22, 0.8, 1.7); tone('square', 210, 28, 0.5, 1); break;
      case 'fuse': tone('sawtooth', 2100, 1500, 0.06, 0.12); break;
      case 'coin': tone('sine', 1400, 1400, 0.08, 0.7); tone('sine', 1900, 1900, 0.22, 0.6, 0.07); break;
      case 'engine': tone('sawtooth', 68 + Math.random() * 10, 58, 0.16, 0.45); break;
      case 'grind': tone('sawtooth', 160 + Math.random() * 40, 90, 0.25, 0.5); break;
      default: tone('sine', 600, 600, 0.08);
    }
  } catch (e) { /* аудио недоступно */ }
}

/* ------------------------------------------------------------------ */
/* Процедурные текстуры                                                */
/* ------------------------------------------------------------------ */

function mulberry(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function speckle(ctx, S, rnd, n, a0, a1, dark = true) {
  for (let i = 0; i < n; i++) {
    const v = dark ? Math.floor(rnd() * 255) : 255;
    ctx.fillStyle = `rgba(${dark ? '0,0,0' : '255,255,255'},${a0 + rnd() * (a1 - a0)})`;
    ctx.fillRect(rnd() * S, rnd() * S, 1 + rnd() * 2, 1 + rnd() * 2);
  }
}

const GEN = {
  plain(c, S) { c.fillStyle = '#e4e4e4'; c.fillRect(0, 0, S, S); },
  concrete(c, S, r) {
    c.fillStyle = '#b9bcbf'; c.fillRect(0, 0, S, S);
    speckle(c, S, r, 3500, 0.03, 0.14, true); speckle(c, S, r, 2500, 0.03, 0.1, false);
    c.strokeStyle = 'rgba(0,0,0,0.18)'; c.lineWidth = 2; c.strokeRect(1, 1, S - 2, S - 2);
  },
  brick(c, S, r) {
    c.fillStyle = '#7d756f'; c.fillRect(0, 0, S, S);
    const rows = 8, cols = 4, bh = S / rows, bw = S / cols;
    for (let y = 0; y < rows; y++) for (let x = -1; x < cols; x++) {
      const ox = (y % 2) * bw / 2, k = 150 + r() * 40;
      c.fillStyle = `rgb(${k + 20},${k * 0.55},${k * 0.45})`;
      c.fillRect(x * bw + ox + 2, y * bh + 2, bw - 4, bh - 4);
    }
    speckle(c, S, r, 2500, 0.04, 0.16, true);
  },
  planks(c, S, r) {
    const n = 5, h = S / n;
    for (let i = 0; i < n; i++) {
      const k = 150 + r() * 40;
      c.fillStyle = `rgb(${k + 25},${k * 0.75},${k * 0.45})`; c.fillRect(0, i * h, S, h);
      c.strokeStyle = 'rgba(60,35,15,0.25)'; c.lineWidth = 1;
      for (let j = 0; j < 9; j++) { c.beginPath(); const y = i * h + r() * h; c.moveTo(0, y); c.lineTo(S, y + (r() - 0.5) * 6); c.stroke(); }
      c.fillStyle = 'rgba(40,25,10,0.55)'; c.fillRect(0, i * h, S, 2);
    }
  },
  tiles(c, S, r) {
    c.fillStyle = '#8c9195'; c.fillRect(0, 0, S, S);
    const n = 4, s = S / n;
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const k = 205 + r() * 20; c.fillStyle = `rgb(${k},${k + 3},${k + 6})`; c.fillRect(x * s + 3, y * s + 3, s - 6, s - 6);
    }
  },
  grass(c, S, r) {
    c.fillStyle = '#5d7d45'; c.fillRect(0, 0, S, S);
    for (let i = 0; i < 2600; i++) {
      const k = 90 + r() * 70; c.strokeStyle = `rgba(${k * 0.55},${k},${k * 0.4},0.55)`;
      const x = r() * S, y = r() * S; c.beginPath(); c.moveTo(x, y); c.lineTo(x + (r() - 0.5) * 4, y - 3 - r() * 6); c.stroke();
    }
  },
  dirt(c, S, r) { c.fillStyle = '#7a6350'; c.fillRect(0, 0, S, S); speckle(c, S, r, 5000, 0.05, 0.25, true); speckle(c, S, r, 2500, 0.03, 0.12, false); },
  metal(c, S, r) {
    c.fillStyle = '#9aa2aa'; c.fillRect(0, 0, S, S);
    for (let i = 0; i < 120; i++) { c.fillStyle = `rgba(255,255,255,${r() * 0.07})`; c.fillRect(0, r() * S, S, 1 + r() * 2); }
    c.strokeStyle = 'rgba(0,0,0,0.35)'; c.lineWidth = 3; c.strokeRect(1.5, 1.5, S - 3, S - 3);
    c.fillStyle = 'rgba(0,0,0,0.35)';
    for (const [x, y] of [[14, 14], [S - 14, 14], [14, S - 14], [S - 14, S - 14]]) { c.beginPath(); c.arc(x, y, 4, 0, 7); c.fill(); }
  },
  checker(c, S) {
    const n = 8, s = S / n;
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { c.fillStyle = (x + y) % 2 ? '#8d9196' : '#dcdfe2'; c.fillRect(x * s, y * s, s, s); }
  },
  sand(c, S, r) { c.fillStyle = '#c9b88c'; c.fillRect(0, 0, S, S); speckle(c, S, r, 6000, 0.03, 0.14, true); speckle(c, S, r, 3000, 0.05, 0.2, false); },
  rock(c, S, r) {
    c.fillStyle = '#767a7d'; c.fillRect(0, 0, S, S);
    for (let i = 0; i < 38; i++) {
      const x = r() * S, y = r() * S, w = 20 + r() * 50, k = 95 + r() * 55;
      c.fillStyle = `rgba(${k},${k + 2},${k + 5},0.55)`; c.beginPath(); c.ellipse(x, y, w, w * 0.6, r() * 3, 0, 7); c.fill();
    }
    speckle(c, S, r, 3500, 0.05, 0.2, true);
  },
  fur(c, S, r) {
    c.fillStyle = '#d8d8d8'; c.fillRect(0, 0, S, S);
    for (let i = 0; i < 3500; i++) {
      const k = 150 + r() * 105; c.strokeStyle = `rgba(${k},${k},${k},0.5)`;
      const x = r() * S, y = r() * S; c.beginPath(); c.moveTo(x, y); c.lineTo(x + (r() - 0.5) * 3, y + 2 + r() * 4); c.stroke();
    }
  },
};

export function makeTextureCanvas(name, size = 256) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const c = cv.getContext('2d');
  (GEN[name] || GEN.plain)(c, size, mulberry(name.split('').reduce((a, ch) => a * 31 + ch.charCodeAt(0), 7)));
  return cv;
}

const texCache = new Map();
// map.textures = { имя: dataURL } для пользовательских текстур
export function getTexture(THREE, name, map) {
  const key = name + '|' + (map && map.textures && map.textures[name] ? map.textures[name].length : 0);
  if (texCache.has(key)) return texCache.get(key);
  let tex;
  if (map && map.textures && map.textures[name]) {
    const img = new Image();
    tex = new THREE.Texture(img);
    img.onload = () => { tex.needsUpdate = true; };
    img.src = map.textures[name];
  } else {
    tex = new THREE.CanvasTexture(makeTextureCanvas(name));
  }
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  texCache.set(key, tex);
  return tex;
}

/* ------------------------------------------------------------------ */
/* Блоки                                                               */
/* ------------------------------------------------------------------ */

export function makeBlockGeometry(THREE, o) {
  const sx = Math.max(0.01, Math.abs(o.size[0])), sy = Math.max(0.01, Math.abs(o.size[1])), sz = Math.max(0.01, Math.abs(o.size[2]));
  const g = new THREE.BoxGeometry(sx, sy, sz);
  const pos = g.attributes.position, nor = g.attributes.normal, uv = g.attributes.uv;
  const tile = Math.max(0.05, o.tile || 2);
  const slice = o.mapping !== 'stretch';
  const taper = o.taper || [1, 1], shear = o.shear || [0, 0];
  const tx = Math.min(4, Math.max(0.05, taper[0])), tz = Math.min(4, Math.max(0.05, taper[1]));
  const off = o.uvOffset || [0, 0];
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    if (slice) {
      const nx = nor.getX(i), ny = nor.getY(i);
      let u, v;
      if (Math.abs(nx) > 0.5) { u = (nx > 0 ? -z : z) / tile; v = y / tile; }
      else if (Math.abs(ny) > 0.5) { u = x / tile; v = (ny > 0 ? -z : z) / tile; }
      else { u = (nor.getZ(i) > 0 ? x : -x) / tile; v = y / tile; }
      uv.setXY(i, u + off[0], v + off[1]);
    }
    const t = Math.min(1, Math.max(0, y / sy + 0.5));
    x = x * (1 + (tx - 1) * t) + shear[0] * t;
    z = z * (1 + (tz - 1) * t) + shear[1] * t;
    pos.setXYZ(i, x, y, z);
  }
  g.computeVertexNormals();
  return g;
}

export function makeBlockMaterial(THREE, o, map) {
  const m = new THREE.MeshStandardMaterial({ color: o.color || '#ffffff', roughness: 0.92, metalness: 0.0 });
  if (o.texture && o.texture !== 'none') m.map = getTexture(THREE, o.texture, map);
  if (o.surface === 'slippery') { m.roughness = 0.25; m.metalness = 0.1; }
  if (o.surface === 'bouncy') m.roughness = 0.6;
  return m;
}

export function buildBlock(THREE, o, map) {
  const mesh = new THREE.Mesh(makeBlockGeometry(THREE, o), makeBlockMaterial(THREE, o, map));
  mesh.position.set(o.pos[0], o.pos[1], o.pos[2]);
  mesh.rotation.set((o.rot[0] || 0) * D2R, (o.rot[1] || 0) * D2R, (o.rot[2] || 0) * D2R, 'XYZ');
  return mesh;
}

/* ------------------------------------------------------------------ */
/* Кнопки                                                              */
/* ------------------------------------------------------------------ */
// Локальная система: основание лежит в z = 0..plate, нажимается к -Z, лицо смотрит в +Z.

const STYLE = {
  round: { shape: 'cyl', r: 0.065, plate: 0.02, capH: 0.03, travel: 0.022, plateR: 0.095 },
  square: { shape: 'box', r: 0.075, plate: 0.02, capH: 0.03, travel: 0.022, plateR: 0.105 },
  big: { shape: 'cyl', r: 0.13, plate: 0.025, capH: 0.045, travel: 0.03, plateR: 0.17 },
};

export function buildButton(THREE, o) {
  const st = STYLE[o.style] || STYLE.round;
  const group = new THREE.Group();
  const plateMat = new THREE.MeshStandardMaterial({ color: '#3a3e43', roughness: 0.8 });
  const capMat = new THREE.MeshStandardMaterial({ color: o.color || '#b24a43', roughness: 0.5 });
  let plateGeo, capGeo;
  if (st.shape === 'cyl') {
    plateGeo = new THREE.CylinderGeometry(st.plateR, st.plateR, st.plate, 28).rotateX(Math.PI / 2);
    capGeo = new THREE.CylinderGeometry(st.r, st.r, st.capH, 28).rotateX(Math.PI / 2);
  } else {
    plateGeo = new THREE.BoxGeometry(st.plateR * 2, st.plateR * 2, st.plate);
    capGeo = new THREE.BoxGeometry(st.r * 2, st.r * 2, st.capH);
  }
  const plate = new THREE.Mesh(plateGeo, plateMat);
  plate.position.z = st.plate / 2;
  group.add(plate);
  const cap = new THREE.Mesh(capGeo, capMat);
  const restZ = st.plate + st.capH / 2;
  cap.position.z = restZ;
  group.add(cap);
  if (o.label) {
    const cv = document.createElement('canvas'); cv.width = cv.height = 128;
    const c = cv.getContext('2d');
    c.fillStyle = 'rgba(255,255,255,0.92)'; c.font = 'bold 22px sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
    wrapText(c, o.label, 64, 64, 112, 26, true);
    const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace;
    const lbl = new THREE.Mesh(new THREE.PlaneGeometry(st.r * 1.7, st.r * 1.7), new THREE.MeshBasicMaterial({ map: t, transparent: true }));
    lbl.position.z = st.capH / 2 + 0.001;
    cap.add(lbl);
  }
  const half = st.r;
  return { group, cap, restZ, travel: st.travel, half, shape: st.shape, plate: st.plate, capH: st.capH };
}

/* ------------------------------------------------------------------ */
/* GUI-панели                                                          */
/* ------------------------------------------------------------------ */

const PPM = 600; // пикселей на метр
const THEME = { bg: '#1e2226', border: '#4a5058', title: '#eef0f2', text: '#b8bec5', btn: '#363c42', hover: '#4b535b', press: '#6c7782', btnText: '#eef0f2' };

export function wrapText(c, text, x, y, maxW, lineH, centered = false) {
  const words = String(text).split(/\s+/);
  const lines = [];
  let line = '';
  for (const w of words) {
    const test = line ? line + ' ' + w : w;
    if (c.measureText(test).width > maxW && line) { lines.push(line); line = w; } else line = test;
  }
  if (line) lines.push(line);
  const y0 = centered ? y - ((lines.length - 1) * lineH) / 2 : y;
  lines.forEach((l, i) => c.fillText(l, x, y0 + i * lineH));
  return lines.length;
}

// g: {title, text, w, buttons:[{label}]}. Возвращает панель с перерисовкой и хит-тестом.
export function buildGuiPanel(THREE, g) {
  const W = Math.round((g.w || 1.2) * PPM);
  const pad = 30, btnH = 62, gap = 14;
  const meas = document.createElement('canvas').getContext('2d');
  meas.font = '28px sans-serif';
  let h = pad;
  const titleH = g.title ? 56 : 0;
  h += titleH;
  let textLines = 0;
  if (g.text) { textLines = wrapText(meas, g.text, 0, 0, W - pad * 2, 34); h += textLines * 34 + 16; }
  const btns = g.buttons || [];
  const btnTop = h;
  h += btns.length * (btnH + gap) + (btns.length ? 0 : -gap) + pad - 6;
  const H = Math.max(h, 90);
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d');
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
  const rects = btns.map((b, i) => ({ x: pad, y: btnTop + i * (btnH + gap), w: W - pad * 2, h: btnH }));
  const state = { hover: -1, press: -1 };

  function draw() {
    ctx.fillStyle = THEME.bg; ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = THEME.border; ctx.lineWidth = 4; ctx.strokeRect(2, 2, W - 4, H - 4);
    ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'left';
    let y = pad;
    if (g.title) { ctx.fillStyle = THEME.title; ctx.font = 'bold 36px sans-serif'; ctx.fillText(g.title, pad, y + 34); y += titleH; }
    if (g.text) { ctx.fillStyle = THEME.text; ctx.font = '28px sans-serif'; wrapText(ctx, g.text, pad, y + 24, W - pad * 2, 34); }
    ctx.font = '30px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    btns.forEach((b, i) => {
      const r = rects[i];
      ctx.fillStyle = state.press === i ? THEME.press : state.hover === i ? THEME.hover : THEME.btn;
      ctx.fillRect(r.x, r.y, r.w, r.h);
      ctx.strokeStyle = THEME.border; ctx.lineWidth = 2; ctx.strokeRect(r.x, r.y, r.w, r.h);
      ctx.fillStyle = THEME.btnText;
      ctx.fillText(b.label || '...', r.x + r.w / 2, r.y + r.h / 2 + 1);
    });
    tex.needsUpdate = true;
  }
  draw();

  const wm = W / PPM, hm = H / PPM;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(wm, hm), new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide }));
  const group = new THREE.Group();
  group.add(mesh);

  return {
    group, mesh, w: wm, h: hm, rects, state,
    // x,y - локальные метры панели, возвращает индекс кнопки или -1
    hit(x, y) {
      const px = x * PPM + W / 2, py = H / 2 - y * PPM;
      for (let i = 0; i < rects.length; i++) {
        const r = rects[i];
        if (px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h) return i;
      }
      return -1;
    },
    set(hover, press) {
      if (state.hover !== hover || state.press !== press) { state.hover = hover; state.press = press; draw(); }
    },
  };
}

/* ------------------------------------------------------------------ */
/* Карты по умолчанию                                                  */
/* ------------------------------------------------------------------ */

export function newMap(name, lobby = false) {
  return {
    id: lobby ? 'lobby' : slug(name) + '-' + Math.random().toString(36).slice(2, 5),
    name, lobby, version: 1,
    sky: { top: '#7f95ab', bottom: '#c4ccd3' },
    fog: { color: '#c4ccd3', near: 30, far: 140 },
    light: { ambient: 0.85, sun: 0.9 },
    killY: -40,
    textures: {},
    objects: [],
  };
}

const B = (name, pos, size, o = {}) => ({
  id: uid('b'), type: 'block', name, pos, rot: [0, 0, 0], size, color: '#ffffff', texture: 'concrete',
  mapping: 'slice', tile: 2, surface: 'normal', collide: true, visible: true, taper: [1, 1], shear: [0, 0], ...o,
});
const SP = (pos, yaw = 0, name = 'Spawn') => ({ id: uid('s'), type: 'spawn', name, pos, rot: [0, yaw, 0] });
const BTN = (name, pos, rot, label, actions, o = {}) => ({
  id: uid('t'), type: 'button', name, pos, rot, style: 'round', color: '#a9473f', sound: 'click', label, actions, ...o,
});
const DS = (name, pos) => ({ id: uid('d'), type: 'dummyspawn', name, pos, rot: [0, 0, 0] });
const GUI = (name, pos, yaw, title, text, buttons = [], o = {}) => ({
  id: uid('g'), type: 'gui', name, pos, rot: [0, yaw, 0], title, text, w: 1.3, visible: true, buttons, ...o,
});

// кнопка на верхней грани пьедестала
function pedestal(name, x, z, h, buttonName, label, actions, color) {
  return [
    B(name + ' base', [x, h / 2, z], [0.7, h, 0.7], { texture: 'metal', color: '#c8ccd0' }),
    BTN(buttonName, [x, h, z], [-90, 0, 0], label, actions, { color }),
  ];
}

// Дополнения лобби: переработчик и демо-дверь. Добавляются и в уже сохранённое лобби (см. Store.migrate).
function lobbyAddons() {
  const door = B('Test door', [0, 1.5, -6], [3, 3, 0.3], { texture: 'metal', color: '#8d969c', door: { move: [0, 3, 0], time: 1.6, open: false, deadly: true } });
  const list = [
    { id: uid('r'), type: 'recycler', name: 'Recycler', pos: [-9, 0, -9], rot: [0, 42, 0] },
    door,
    B('Door post L', [-2.1, 1.5, -6], [1.2, 3, 0.6], { texture: 'concrete' }),
    B('Door post R', [2.1, 1.5, -6], [1.2, 3, 0.6], { texture: 'concrete' }),
    ...pedestal('Door', 0, -4.2, 1.0, 'Door button', 'Дверь', [{ type: 'toggleDoor', target: 'Test door' }], '#3f9a52'),
  ];
  list.forEach((o) => { o.addon = true; });
  return list;
}

export function defaultMaps() {
  const maps = [];

  // ---------------- Лобби ----------------
  const lobby = newMap('Лобби', true);
  lobby.sky = { top: '#6f8398', bottom: '#b7c0c8' };
  lobby.fog = { color: '#b7c0c8', near: 25, far: 90 };
  lobby.objects.push(
    B('Floor', [0, -0.25, 0], [26, 0.5, 26], { texture: 'tiles', tile: 2, color: '#d0d4d8' }),
    B('Wall back', [0, 3, -13.25], [26.5, 6, 0.5], { texture: 'concrete', color: '#aeb4ba' }),
    B('Wall front', [0, 3, 13.25], [26.5, 6, 0.5], { texture: 'concrete', color: '#aeb4ba' }),
    B('Wall left', [-13.25, 3, 0], [0.5, 6, 26], { texture: 'concrete', color: '#aeb4ba' }),
    B('Wall right', [13.25, 3, 0], [0.5, 6, 26], { texture: 'concrete', color: '#aeb4ba' }),
    B('Step 1', [-8, 0.4, 5], [3, 0.8, 3], { texture: 'planks' }),
    B('Step 2', [-8, 0.9, 8.5], [3, 1.8, 3], { texture: 'planks' }),
    B('Step 3', [-4, 1.4, 9.5], [3, 2.8, 3], { texture: 'planks' }),
    B('Slide', [8.5, 1.0, 6], [3, 0.3, 8], { texture: 'metal', surface: 'slippery', rot: [18, 0, 0], color: '#aab8c4' }),
    B('Bounce pad', [7, 0.15, -2.5], [3, 0.3, 3], { texture: 'plain', surface: 'bouncy', color: '#6d8fa8' }),
    SP([0, 0.05, 7], 0, 'Spawn'),
    { id: uid('m'), type: 'maplist', name: 'Map selector', pos: [0, 1.55, -12.9], rot: [0, 0, 0], title: 'Карты', text: 'Нажми пальцем на карту.', w: 1.5, visible: true, buttons: [] },
    GUI('Hint', [-4.5, 1.5, -12.9], 0, 'Управление',
      'Отталкивайся руками от пола и стен. Сожми хват, чтобы согнуть средний палец, курок - указательный, кнопка A/B - большой.'),
    ...pedestal('Dummy', 5, -10, 1.0, 'Spawn dummy', 'Манекен', [{ type: 'spawnDummy', target: 'Dummy spawn' }, { type: 'sound', value: 'pop' }], '#58708a'),
    ...pedestal('Clear', 6.3, -10, 1.0, 'Clear dummies', 'Убрать', [{ type: 'clearDummies' }, { type: 'sound', value: 'thud' }], '#5b5f64'),
    DS('Dummy spawn', [5.6, 0.0, -7.5]),
    ...lobbyAddons(),
  );
  maps.push(lobby);

  // ---------------- Cubes ----------------
  const cubes = newMap('Cubes');
  cubes.sky = { top: '#86a2b8', bottom: '#d0d8dd' };
  cubes.objects.push(
    B('Ground', [0, -0.25, 0], [60, 0.5, 60], { texture: 'grass', tile: 3, color: '#cfd8c8' }),
    SP([0, 0.05, 0], 0),
  );
  const rnd = mulberryLocal(11);
  for (let i = 0; i < 14; i++) {
    const a = (i / 14) * Math.PI * 2, r = 6 + rnd() * 9, h = 1 + rnd() * 5;
    cubes.objects.push(B('Pillar ' + (i + 1), [Math.cos(a) * r, h / 2, Math.sin(a) * r], [1.4 + rnd() * 1.5, h, 1.4 + rnd() * 1.5],
      { texture: i % 3 === 0 ? 'brick' : i % 3 === 1 ? 'rock' : 'concrete' }));
  }
  cubes.objects.push(
    B('Ice', [0, 0.1, -6], [6, 0.2, 6], { texture: 'plain', surface: 'slippery', color: '#bcd4e4' }),
    B('Bounce', [-6, 0.15, 4], [3, 0.3, 3], { texture: 'plain', surface: 'bouncy', color: '#7f9ab0' }),
    ...pedestal('Lobby', 3, 3, 1.0, 'To lobby', 'Лобби', [{ type: 'loadLobby' }], '#5b5f64'),
    ...pedestal('Dummy', 4.3, 3, 1.0, 'Spawn dummy', 'Манекен', [{ type: 'spawnDummy' }, { type: 'sound', value: 'pop' }], '#58708a'),
    DS('Dummy spawn', [3.6, 0, 1.2]),
  );
  maps.push(cubes);

  // ---------------- Canyon ----------------
  const canyon = newMap('Canyon');
  canyon.sky = { top: '#b69a7c', bottom: '#e0d3bd' };
  canyon.fog = { color: '#e0d3bd', near: 20, far: 100 };
  canyon.objects.push(
    B('Floor', [0, -0.5, 0], [10, 1, 90], { texture: 'sand', tile: 3 }),
    B('Wall L', [-5.5, 9, 0], [1, 20, 90], { texture: 'rock', tile: 3, color: '#d9c4a8' }),
    B('Wall R', [5.5, 9, 0], [1, 20, 90], { texture: 'rock', tile: 3, color: '#d9c4a8' }),
    B('End', [0, 9, -45.5], [12, 20, 1], { texture: 'rock', tile: 3, color: '#d9c4a8' }),
    B('Back', [0, 9, 45.5], [12, 20, 1], { texture: 'rock', tile: 3, color: '#d9c4a8' }),
    SP([0, 0.05, 38], 0),
  );
  for (let i = 0; i < 9; i++) {
    const side = i % 2 ? 1 : -1;
    canyon.objects.push(B('Ledge ' + (i + 1), [side * 3.4, 2 + i * 1.8, 30 - i * 8], [2.6, 0.5, 4], { texture: 'rock', color: '#e0ccb0' }));
  }
  canyon.objects.push(
    B('Top bridge', [0, 18.5, -38], [9, 0.6, 10], { texture: 'planks' }),
    ...pedestal('Lobby', 2, 36, 1.0, 'To lobby', 'Лобби', [{ type: 'loadLobby' }], '#5b5f64'),
    ...pedestal('Dummy', 3.3, 36, 1.0, 'Spawn dummy', 'Манекен', [{ type: 'spawnDummy' }, { type: 'sound', value: 'pop' }], '#58708a'),
    DS('Dummy spawn', [2.7, 0, 33.5]),
  );
  maps.push(canyon);

  // ---------------- Tower ----------------
  const tower = newMap('Tower');
  tower.sky = { top: '#667b90', bottom: '#aeb9c3' };
  tower.objects.push(
    B('Ground', [0, -0.25, 0], [50, 0.5, 50], { texture: 'concrete', tile: 3, color: '#a9aeb3' }),
    B('Core', [0, 12, 0], [3, 24, 3], { texture: 'brick', color: '#d4cfcc' }),
    SP([8, 0.05, 8], 0),
  );
  for (let i = 0; i < 16; i++) {
    const a = i * 0.9, r = 5.2;
    tower.objects.push(B('Step ' + (i + 1), [Math.cos(a) * r, 1.2 + i * 1.45, Math.sin(a) * r], [2.2, 0.35, 2.2],
      { texture: 'planks', rot: [0, -a * 57.3, 0] }));
  }
  tower.objects.push(
    B('Roof', [0, 24.3, 0], [9, 0.6, 9], { texture: 'metal', tile: 3 }),
    B('Roof bounce', [0, 24.75, 0], [3, 0.3, 3], { texture: 'plain', surface: 'bouncy', color: '#6d8fa8' }),
    ...pedestal('Lobby', 5, 11, 1.0, 'To lobby', 'Лобби', [{ type: 'loadLobby' }], '#5b5f64'),
    ...pedestal('Dummy', 6.3, 11, 1.0, 'Spawn dummy', 'Манекен', [{ type: 'spawnDummy' }, { type: 'sound', value: 'pop' }], '#58708a'),
    DS('Dummy spawn', [5.6, 0, 8.6]),
  );
  maps.push(tower);

  // ---------------- Шахта ----------------
  const mine = newMap('Mine');
  mine.sky = { top: '#7a828a', bottom: '#4a5057' };
  mine.fog = { color: '#101316', near: 5, far: 40 };
  mine.light = { ambient: 0.9, sun: 0.15 };
  mine.objects.push(
    { id: uid('n'), type: 'mine', name: 'Mine', pos: [0, 0, 0], rot: [0, 0, 0], seed: 1337 },
    { id: uid('r'), type: 'recycler', name: 'Recycler', pos: [-2.9, 0, -2.2], rot: [0, 53, 0] },
    SP([0, 0.05, 0.5], 0),
    ...pedestal('Lobby', 2.4, 2.4, 1.0, 'To lobby', 'Лобби', [{ type: 'loadLobby' }], '#5b5f64'),
    ...pedestal('Dummy', 3.6, 1.6, 1.0, 'Spawn dummy', 'Манекен', [{ type: 'spawnDummy' }, { type: 'sound', value: 'pop' }], '#58708a'),
    DS('Dummy spawn', [3.2, 0, -1.2]),
  );
  maps.push(mine);

  return maps;
}

function mulberryLocal(seed) { return mulberry(seed); }

/* ------------------------------------------------------------------ */
/* Добавление новых объектов в редакторе                              */
/* ------------------------------------------------------------------ */

export function makeObject(type, pos = [0, 1, 0]) {
  switch (type) {
    case 'block': return B('Block', pos, [2, 1, 2]);
    case 'plane': return B('Plane', pos, [4, 0.1, 4], { texture: 'tiles' });
    case 'spawn': return SP(pos, 0, 'Spawn');
    case 'button': return BTN('Button', pos, [0, 0, 0], '', [{ type: 'sound', value: 'beep' }]);
    case 'gui': return GUI('GUI', pos, 0, 'Заголовок', 'Текст', [{ label: 'OK', actions: [{ type: 'closeGui', target: 'GUI' }] }]);
    case 'maplist': return { id: uid('m'), type: 'maplist', name: 'Map selector', pos, rot: [0, 0, 0], title: 'Карты', text: '', w: 1.5, visible: true, buttons: [] };
    case 'dummyspawn': return DS('Dummy spawn', pos);
    case 'mine': return { id: uid('n'), type: 'mine', name: 'Mine', pos: [0, 0, 0], rot: [0, 0, 0], seed: 1337 };
    case 'recycler': return { id: uid('r'), type: 'recycler', name: 'Recycler', pos, rot: [0, 0, 0] };
    default: return null;
  }
}
