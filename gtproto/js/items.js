// Модели и данные предметов, руды, залежей и переработчика.
// Модели перенесены из item-model-preview.html. Единицы - метры после применения def.scale.

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { GEM_GLB_BASE64 } from './gem_glb.js';

/* ------------------------------------------------------------------ */
/* Данные                                                              */
/* ------------------------------------------------------------------ */

export const ORE_TYPES = ['gold', 'sapphire', 'diamond', 'emerald'];
export const ORE_NAMES = { gold: 'Золото', sapphire: 'Сапфир', diamond: 'Алмаз', emerald: 'Изумруд' };
export const SIZE_NAMES = ['мелкий', 'средний', 'крупный'];
// цена за кусок: [мелкий, средний, крупный]. Золото и сапфир равны, изумруд самый дорогой.
export const ORE_PRICE = {
  gold: [10, 25, 60],
  sapphire: [25, 25, 25],
  diamond: [30, 75, 180],
  emerald: [60, 150, 360],
};
export const ORE_SIZES = { gold: [0, 1, 2], sapphire: [1], diamond: [0, 1, 2], emerald: [0, 1, 2] };
export const oreValue = (type, size) => ORE_PRICE[type][size];

// сколько ударов нужно залежи: [золото/сапфир, алмаз/изумруд]
export const HITS = {
  wood: { gold: 4, sapphire: 4, diamond: 10, emerald: 10 },
  iron: { gold: 2, sapphire: 2, diamond: 5, emerald: 5 },
  axe: { gold: 6, sapphire: 6, diamond: 14, emerald: 14 },
  chainsaw: { gold: 2, sapphire: 2, diamond: 5, emerald: 5 },
};

/* ------------------------------------------------------------------ */
/* Материалы                                                           */
/* ------------------------------------------------------------------ */

const materialCache = new Map();
const surfaceCache = new Map();

function surfaceTexture(family) {
  if (surfaceCache.has(family)) return surfaceCache.get(family);
  const cv = document.createElement('canvas');
  cv.width = cv.height = 256;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#eeeeee'; ctx.fillRect(0, 0, 256, 256);
  let seed = family === 'wood' ? 77 : family === 'fabric' ? 141 : family === 'metal' ? 229 : 317;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) | 0; return (seed >>> 0) / 4294967296; };
  if (family === 'wood') {
    for (let i = 0; i < 50; i++) {
      const x = rnd() * 256;
      ctx.strokeStyle = 'rgba(48,38,28,' + (0.03 + rnd() * 0.09) + ')'; ctx.lineWidth = 1 + rnd() * 2;
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.bezierCurveTo(x + (rnd() - 0.5) * 10, 70, x + (rnd() - 0.5) * 8, 180, x + (rnd() - 0.5) * 6, 256); ctx.stroke();
    }
  } else if (family === 'fabric') {
    for (let i = 0; i <= 256; i += 4) {
      ctx.strokeStyle = 'rgba(28,32,28,.05)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, 256); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, i); ctx.lineTo(256, i); ctx.stroke();
    }
  } else if (family === 'metal') {
    for (let i = 0; i < 110; i++) {
      const y = rnd() * 256;
      ctx.strokeStyle = 'rgba(28,33,36,' + (0.02 + rnd() * 0.07) + ')'; ctx.lineWidth = 0.5 + rnd();
      ctx.beginPath(); ctx.moveTo(rnd() * 40, y); ctx.lineTo(125 + rnd() * 130, y + (rnd() - 0.5) * 3); ctx.stroke();
    }
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  surfaceCache.set(family, tex);
  return tex;
}

function material(key, color, roughness = 0.72, metalness = 0) {
  if (!materialCache.has(key)) {
    const m = new THREE.MeshStandardMaterial({ color, roughness, metalness });
    if (key.startsWith('wood')) m.map = surfaceTexture('wood');
    else if (key.startsWith('bag')) m.map = surfaceTexture('fabric');
    else if (key.startsWith('steel')) m.map = surfaceTexture('metal');
    m.userData.shared = true;
    materialCache.set(key, m);
  }
  return materialCache.get(key);
}

export const mats = {
  wood: material('wood', '#75563b', 0.86), woodLight: material('woodLight', '#98734d', 0.82), woodDark: material('woodDark', '#45372d', 0.84),
  steel: material('steel', '#747b7f', 0.42, 0.58), steelDark: material('steelDark', '#3c4246', 0.55, 0.48), steelLight: material('steelLight', '#a4aaad', 0.34, 0.62),
  leather: material('leather', '#403c35', 0.86), bag: material('bag', '#51594c', 0.91), bagLight: material('bagLight', '#737666', 0.84),
  rubber: material('rubber', '#292d2f', 0.92), red: material('red', '#7e3934', 0.78, 0.05), redLight: material('redLight', '#a04d43', 0.7, 0.04),
  cream: material('cream', '#c1b59d', 0.82), dark: material('dark', '#222628', 0.84, 0.08),
  orange: material('orange', '#bd762b', 0.58, 0.12), orangeLight: material('orangeLight', '#dc963f', 0.52, 0.1),
  gold: material('gold', '#aa8545', 0.44, 0.52), sapphire: material('sapphire', '#685477', 0.43, 0.34),
  diamond: material('diamond', '#9fb5ba', 0.36, 0.42), emerald: material('emerald', '#52785e', 0.4, 0.34),
};

/* ------------------------------------------------------------------ */
/* Помощники построения                                                */
/* ------------------------------------------------------------------ */

function mesh(parent, geometry, mat, pos, rot, scale) {
  const m = new THREE.Mesh(geometry, mat);
  if (pos) m.position.set(pos[0], pos[1], pos[2]);
  if (rot) m.rotation.set(rot[0], rot[1], rot[2]);
  if (scale) m.scale.set(scale[0], scale[1], scale[2]);
  parent.add(m);
  return m;
}
const box = (p, size, pos, mat, rot) => mesh(p, new THREE.BoxGeometry(size[0], size[1], size[2]), mat, pos, rot);
const cylinder = (p, rt, rb, h, pos, mat, seg, rot) => mesh(p, new THREE.CylinderGeometry(rt, rb, h, seg || 16), mat, pos, rot);
function tube(parent, points, radius, mat, segments) {
  const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(p[0], p[1], p[2])));
  return mesh(parent, new THREE.TubeGeometry(curve, segments || 32, radius, 8, false), mat);
}
function labelPlane(parent, text, pos, size, bg = '#25292c', fg = '#e1e4e5') {
  const cv = document.createElement('canvas'); cv.width = 256; cv.height = 80;
  const c = cv.getContext('2d');
  c.fillStyle = bg; c.fillRect(0, 0, 256, 80);
  c.strokeStyle = '#7b8387'; c.lineWidth = 4; c.strokeRect(2, 2, 252, 76);
  c.fillStyle = fg; c.textAlign = 'center'; c.textBaseline = 'middle'; c.font = '600 24px system-ui, sans-serif';
  c.fillText(text, 128, 40, 236);
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
  return mesh(parent, new THREE.PlaneGeometry(size[0], size[1]), new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide }), pos);
}

/* ------------------------------------------------------------------ */
/* Модели предметов                                                    */
/* ------------------------------------------------------------------ */

function makePickHead(iron) {
  const g = new THREE.Group();
  const s = new THREE.Shape();
  s.moveTo(-0.62, 0.25);
  s.quadraticCurveTo(-0.57, 0.3, -0.45, 0.36); s.quadraticCurveTo(-0.24, 0.47, -0.08, 0.49); s.quadraticCurveTo(0, 0.5, 0.08, 0.49);
  s.quadraticCurveTo(0.24, 0.47, 0.45, 0.36); s.quadraticCurveTo(0.57, 0.3, 0.62, 0.25); s.quadraticCurveTo(0.58, 0.34, 0.45, 0.4);
  s.quadraticCurveTo(0.28, 0.48, 0.12, 0.55); s.quadraticCurveTo(0, 0.58, -0.12, 0.55); s.quadraticCurveTo(-0.28, 0.48, -0.45, 0.4);
  s.quadraticCurveTo(-0.58, 0.34, -0.62, 0.25); s.closePath();
  const geo = new THREE.ExtrudeGeometry(s, { depth: 0.12, bevelEnabled: true, bevelSegments: 2, steps: 1, bevelSize: 0.018, bevelThickness: 0.012 });
  geo.translate(0, 0, -0.06);
  mesh(g, geo, iron ? mats.steel : mats.woodDark, [0, 0, 0]);
  box(g, [0.15, 0.14, 0.16], [0, 0.52, 0], iron ? mats.steelDark : mats.woodDark);
  return g;
}

function makePick(iron) {
  const g = new THREE.Group();
  cylinder(g, 0.031, 0.046, 0.91, [0, 0.04, 0], mats.wood, 12, [0, 0, -0.018]);
  cylinder(g, 0.048, 0.048, 0.055, [0, -0.385, 0], mats.woodDark, 12);
  for (let i = 0; i < 3; i++) cylinder(g, 0.047, 0.047, 0.016, [0, -0.31 + i * 0.035, 0], i === 1 ? mats.cream : mats.leather, 12);
  cylinder(g, 0.041, 0.041, 0.09, [0, 0.47, 0], iron ? mats.steelDark : mats.woodDark, 12);
  g.add(makePickHead(iron));
  return g;
}

function makeAxe() {
  const g = new THREE.Group();
  cylinder(g, 0.028, 0.04, 0.95, [0, 0, 0], mats.wood, 12, [0, 0, 0.01]);
  cylinder(g, 0.044, 0.044, 0.05, [0, -0.46, 0], mats.woodDark, 12);
  box(g, [0.2, 0.2, 0.075], [0.05, 0.36, 0], mats.steelDark);
  const blade = new THREE.Shape();
  blade.moveTo(0, 0.1); blade.lineTo(0.2, 0.2); blade.quadraticCurveTo(0.27, 0, 0.2, -0.2); blade.lineTo(0, -0.1); blade.closePath();
  const bg = new THREE.ExtrudeGeometry(blade, { depth: 0.03, bevelEnabled: true, bevelSize: 0.008, bevelThickness: 0.008, bevelSegments: 1 });
  bg.translate(0, 0, -0.015);
  mesh(g, bg, mats.steelLight, [0.12, 0.36, 0]);
  box(g, [0.08, 0.14, 0.06], [-0.1, 0.36, 0], mats.steelDark);
  return g;
}

function makeChainsaw() {
  const g = new THREE.Group();
  box(g, [0.46, 0.235, 0.19], [-0.16, 0.015, 0], mats.steelDark);
  box(g, [0.39, 0.145, 0.194], [-0.17, 0.095, 0], mats.orange, [0, 0, -0.025]);
  box(g, [0.28, 0.105, 0.198], [-0.29, 0.045, 0], mats.orangeLight, [0, 0, -0.03]);
  box(g, [0.2, 0.08, 0.198], [0.045, -0.075, 0], mats.steel);
  box(g, [0.13, 0.08, 0.2], [-0.4, -0.035, 0], mats.dark);
  cylinder(g, 0.071, 0.071, 0.027, [-0.22, 0.018, -0.102], mats.steel, 20, [Math.PI / 2, 0, 0]);
  box(g, [0.69, 0.066, 0.044], [0.34, 0.008, 0], mats.steelDark, [0, 0, 0.008]);
  box(g, [0.62, 0.018, 0.047], [0.34, 0.025, 0], mats.steelLight, [0, 0, 0.008]);
  const cf = [[0.005, 0.053, -0.027], [0.64, 0.056, -0.027], [0.71, 0.02, -0.027], [0.68, -0.025, -0.027], [0.04, -0.026, -0.027], [-0.02, 0.005, -0.027]];
  tube(g, cf, 0.009, mats.rubber, 44);
  tube(g, cf.map((p) => [p[0], p[1], -p[2]]), 0.009, mats.rubber, 44);
  const toothGeo = new THREE.ConeGeometry(0.009, 0.022, 4);
  for (let i = 0; i < 13; i++) {
    const x = 0.04 + i * 0.048;
    mesh(g, toothGeo, mats.steelLight, [x, 0.049, -0.028], [0, 0, Math.PI / 2]);
    mesh(g, toothGeo, mats.steelLight, [x, -0.024, -0.028], [0, 0, -Math.PI / 2]);
    mesh(g, toothGeo, mats.steelLight, [x, 0.049, 0.028], [0, 0, Math.PI / 2]);
    mesh(g, toothGeo, mats.steelLight, [x, -0.024, 0.028], [0, 0, -Math.PI / 2]);
  }
  tube(g, [[-0.34, 0.1, 0], [-0.31, 0.245, 0], [-0.12, 0.27, 0], [0.045, 0.22, 0]], 0.021, mats.rubber, 30);
  tube(g, [[0.045, -0.07, 0], [0.04, -0.19, 0], [-0.22, -0.205, 0], [-0.36, -0.13, 0], [-0.34, -0.03, 0]], 0.02, mats.rubber, 32);
  box(g, [0.1, 0.06, 0.15], [-0.34, -0.01, 0], mats.steelDark);
  labelPlane(g, 'APE 02', [-0.12, 0.1, -0.111], [0.095, 0.03]);
  g.scale.set(0.92, 0.9, 0.72);
  return g;
}

function makeDynamite() {
  const g = new THREE.Group();
  cylinder(g, 0.069, 0.073, 0.46, [0, 0, 0], mats.red, 10);
  cylinder(g, 0.068, 0.068, 0.018, [0, 0.237, 0], mats.cream, 10);
  cylinder(g, 0.068, 0.068, 0.018, [0, -0.237, 0], mats.cream, 10);
  cylinder(g, 0.074, 0.074, 0.026, [0, 0.197, 0], mats.redLight, 10);
  cylinder(g, 0.074, 0.074, 0.026, [0, -0.197, 0], mats.redLight, 10);
  cylinder(g, 0.076, 0.076, 0.03, [0, 0.25, 0], mats.steelDark, 10);
  cylinder(g, 0.018, 0.018, 0.045, [0, 0.276, 0], mats.dark, 8);
  labelPlane(g, 'DYNAMITE', [0, 0.012, -0.073], [0.125, 0.062], '#bbaa8d', '#43392f');
  tube(g, [[0, 0.275, 0], [0.025, 0.325, 0.005], [0.055, 0.34, 0.015], [0.075, 0.38, 0.02], [0.105, 0.405, 0.025]], 0.009, mats.cream, 22);
  cylinder(g, 0.016, 0.016, 0.03, [0.106, 0.414, 0.025], mats.dark, 8);
  cylinder(g, 0.03, 0.03, 0.022, [-0.034, 0.276, 0], mats.redLight, 14);   // кнопка поджига
  cylinder(g, 0.036, 0.036, 0.008, [-0.034, 0.264, 0], mats.dark, 14);
  return g;
}

function makeBackpack() {
  const g = new THREE.Group();
  const s = new THREE.Shape();
  s.moveTo(-0.24, -0.31); s.lineTo(0.19, -0.31); s.quadraticCurveTo(0.27, -0.28, 0.27, -0.19); s.lineTo(0.26, 0.2);
  s.quadraticCurveTo(0.25, 0.3, 0.16, 0.31); s.lineTo(-0.17, 0.31); s.quadraticCurveTo(-0.27, 0.29, -0.27, 0.19); s.lineTo(-0.27, -0.19);
  s.quadraticCurveTo(-0.27, -0.28, -0.24, -0.31);
  const geo = new THREE.ExtrudeGeometry(s, { depth: 0.24, bevelEnabled: true, bevelSegments: 3, steps: 1, bevelSize: 0.035, bevelThickness: 0.035 });
  geo.translate(0, 0, -0.12);
  mesh(g, geo, mats.bag, [0, 0, 0]);
  box(g, [0.46, 0.21, 0.08], [0, -0.135, -0.18], mats.bagLight, [0, 0, -0.015]);
  box(g, [0.47, 0.12, 0.08], [0, 0.19, -0.16], mats.bagLight, [0.12, 0, 0]);
  box(g, [0.16, 0.105, 0.025], [0, 0.105, -0.24], mats.leather);
  box(g, [0.14, 0.23, 0.15], [-0.285, -0.07, 0], mats.bagLight);
  box(g, [0.14, 0.23, 0.15], [0.285, -0.07, 0], mats.bagLight);
  tube(g, [[-0.19, -0.3, 0.14], [-0.21, -0.1, 0.18], [-0.2, 0.18, 0.17], [-0.13, 0.31, 0.12], [0, 0.34, 0.1], [0.13, 0.31, 0.12], [0.2, 0.18, 0.17], [0.21, -0.1, 0.18], [0.19, -0.3, 0.14]], 0.04, mats.leather, 56);
  cylinder(g, 0.105, 0.105, 0.025, [0, 0.32, 0], mats.dark, 24);                                    // отверстие
  mesh(g, new THREE.TorusGeometry(0.125, 0.022, 10, 32), mats.bagLight, [0, 0.338, 0], [Math.PI / 2, 0, 0]);
  tube(g, [[-0.13, 0.35, -0.025], [-0.08, 0.39, -0.025], [0, 0.385, -0.025], [0.08, 0.39, -0.025], [0.13, 0.35, -0.025]], 0.012, mats.cream, 22);
  return g;
}

/* ------------------------------------------------------------------ */
/* Руда                                                                */
/* ------------------------------------------------------------------ */

function seeded(seed) {
  let x = seed | 0;
  return () => { x = (x * 1664525 + 1013904223) | 0; return (x >>> 0) / 4294967296; };
}

function roughNuggetGeometry(seed, detail) {
  const rnd = seeded(seed);
  const geo = new THREE.DodecahedronGeometry(1, detail || 0);
  const attr = geo.attributes.position;
  const radiusByVertex = new Map();
  for (let i = 0; i < attr.count; i++) {
    const x = attr.getX(i), y = attr.getY(i), z = attr.getZ(i);
    const key = x.toFixed(6) + ',' + y.toFixed(6) + ',' + z.toFixed(6);
    if (!radiusByVertex.has(key)) radiusByVertex.set(key, 0.84 + rnd() * 0.3);
    const r = radiusByVertex.get(key);
    attr.setXYZ(i, x * r, y * r, z * r);
  }
  attr.needsUpdate = true;
  const flat = geo.index ? geo.toNonIndexed() : geo;
  if (flat !== geo) geo.dispose();
  flat.computeVertexNormals();
  return flat;
}

const oreMats = { gold: mats.gold, sapphire: mats.sapphire, diamond: mats.diamond, emerald: mats.emerald };
const sizeScales = [0.72, 1, 1.38];

export function buildOreModel(type, sizeIndex) {
  const g = new THREE.Group();
  if (type === 'sapphire') {
    let mat = materialCache.get('sapphirePickup');
    if (!mat) {
      mat = new THREE.MeshPhysicalMaterial({ color: '#8061a7', roughness: 0.28, metalness: 0.18, clearcoat: 0.82, clearcoatRoughness: 0.18, flatShading: true });
      mat.userData.shared = true; materialCache.set('sapphirePickup', mat);
    }
    mesh(g, roughNuggetGeometry(1743, 1), mat, [0, 0, 0], [0.16, 0.34, -0.12], [0.145, 0.112, 0.13]);
    return g;
  }
  const key = 'ore-' + type;
  let mat = materialCache.get(key);
  if (!mat) { mat = oreMats[type].clone(); mat.flatShading = true; mat.userData.shared = true; materialCache.set(key, mat); }
  const seed = 318 + sizeIndex * 107 + type.length * 53;
  const count = type === 'gold' ? 4 : 3;
  const offsets = [[0, 0.012, 0], [-0.065, 0.025, 0.012], [0.06, 0.02, 0.025], [0.005, -0.025, 0.055]];
  for (let i = 0; i < count; i++) {
    const radius = i === 0 ? 0.118 : 0.064 + (i % 3) * 0.012;
    mesh(g, roughNuggetGeometry(seed + i * 41, 0), mat, offsets[i], [i * 0.61, i * 0.83, i * 0.27], [radius * (1.08 + (i % 2) * 0.22), radius * (0.72 + (i % 3) * 0.2), radius]);
  }
  g.scale.setScalar(sizeScales[sizeIndex]);
  return g;
}

/* ------------------------------------------------------------------ */
/* Залежи                                                              */
/* ------------------------------------------------------------------ */

const depositPalette = {
  sapphire: { base: '#281c3d', lights: ['#8e56ce', '#d5a4ff', '#44b9ff'], emissive: '#b77bff', crack: '#f0d7ff' },
  gold: { base: '#49310e', lights: ['#e4aa32', '#fff1a6', '#ff7d27'], emissive: '#ffd166', crack: '#fff2c2' },
  emerald: { base: '#123426', lights: ['#40bd77', '#afffc2', '#31a9a4'], emissive: '#76f2a2', crack: '#d0ffe1' },
  diamond: { base: '#123846', lights: ['#3cc5e9', '#b9ffff', '#678aff'], emissive: '#74e6ff', crack: '#ddffff' },
};
const oreTextureCache = new Map();

function iridescentTexture(type) {
  if (oreTextureCache.has(type)) return oreTextureCache.get(type);
  const palette = depositPalette[type];
  const cv = document.createElement('canvas'); cv.width = cv.height = 256;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = palette.base; ctx.fillRect(0, 0, 256, 256);
  const gr = ctx.createLinearGradient(0, 20, 256, 235);
  gr.addColorStop(0, palette.lights[0]); gr.addColorStop(0.48, palette.lights[1]); gr.addColorStop(1, palette.lights[2]);
  ctx.globalAlpha = 0.3; ctx.fillStyle = gr; ctx.fillRect(0, 0, 256, 256); ctx.globalAlpha = 1;
  const rnd = seeded(type.length * 991 + type.charCodeAt(0) * 37);
  ctx.globalCompositeOperation = 'screen';
  for (let i = 0; i < 90; i++) {
    const x = rnd() * 256, y = rnd() * 256, r = 6 + rnd() * 48;
    const glow = ctx.createRadialGradient(x, y, 0, x, y, r);
    glow.addColorStop(0, 'rgba(255,255,255,' + (0.025 + rnd() * 0.11) + ')'); glow.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = glow; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  }
  ctx.globalCompositeOperation = 'source-over';
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
  oreTextureCache.set(type, tex);
  return tex;
}

function depositMaterial(type, core) {
  const key = 'deposit-' + (core ? 'core-' : '') + type;
  if (!materialCache.has(key)) {
    const p = depositPalette[type], tex = iridescentTexture(type);
    // MeshStandard вместо Physical с transmission: дешевле на Quest
    const mat = new THREE.MeshStandardMaterial({ color: '#ffffff', map: tex, emissive: p.emissive, emissiveMap: tex, emissiveIntensity: core ? 0.8 : 0.6, roughness: core ? 0.25 : 0.16, metalness: 0.12, flatShading: true });
    mat.userData.shared = true; materialCache.set(key, mat);
  }
  return materialCache.get(key);
}

function crackMaterial(type, stage) {
  const key = 'crack-' + type + '-' + stage;
  if (materialCache.has(key)) return materialCache.get(key);
  const palette = depositPalette[type], cv = document.createElement('canvas'); cv.width = cv.height = 512;
  const ctx = cv.getContext('2d');
  const branches = [
    { level: 1, p: [[256, 237], [272, 210], [264, 182], [287, 157], [281, 129], [301, 104]] },
    { level: 1, p: [[265, 195], [238, 177], [227, 151], [205, 137]] },
    { level: 2, p: [[264, 182], [246, 157], [250, 130], [235, 106], [241, 84]] },
    { level: 2, p: [[287, 157], [316, 149], [332, 126], [352, 115]] },
    { level: 2, p: [[238, 177], [212, 190], [192, 182], [171, 196]] },
    { level: 3, p: [[281, 129], [272, 103], [282, 82], [276, 61]] },
    { level: 3, p: [[227, 151], [205, 158], [191, 142], [170, 135]] },
    { level: 3, p: [[316, 149], [340, 162], [362, 155], [384, 168]] },
  ];
  ctx.lineCap = ctx.lineJoin = 'round';
  for (const b of branches) {
    if (b.level > stage) continue;
    ctx.strokeStyle = 'rgba(8,12,18,.78)'; ctx.lineWidth = 7 - stage;
    ctx.beginPath(); ctx.moveTo(b.p[0][0], b.p[0][1]); for (let i = 1; i < b.p.length; i++) ctx.lineTo(b.p[i][0], b.p[i][1]); ctx.stroke();
    ctx.strokeStyle = palette.crack; ctx.lineWidth = 2; ctx.globalAlpha = 0.92;
    ctx.beginPath(); ctx.moveTo(b.p[0][0], b.p[0][1]); for (let i = 1; i < b.p.length; i++) ctx.lineTo(b.p[i][0], b.p[i][1]); ctx.stroke();
    ctx.globalAlpha = 1;
  }
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, alphaTest: 0.025, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 });
  mat.userData.shared = true; materialCache.set(key, mat);
  return mat;
}

let gemPromise = null;
function loadGem() {
  if (!gemPromise) {
    gemPromise = (async () => {
      try {
        const bin = atob(GEM_GLB_BASE64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const gltf = await new GLTFLoader().parseAsync(bytes.buffer, '');
        return gltf.scene;
      } catch (e) { console.warn('GLB залежи не загрузился, запасная модель', e); return null; }
    })();
  }
  return gemPromise;
}

// Залежь стоит основанием на y = 0, высота ~height. userData.setStage(0..3) показывает трещины.
export async function buildDeposit(type, height = 0.62) {
  const root = new THREE.Group(), overlay = new THREE.Group();
  const source = await loadGem();
  const core = roughNuggetGeometry(8800 + type.length * 37, 1);
  if (source) {
    const bounds = new THREE.Box3().setFromObject(source);
    const size = bounds.getSize(new THREE.Vector3()), center = bounds.getCenter(new THREE.Vector3());
    const scale = (1.18 / Math.max(size.x, size.y, size.z)) * (height / 0.62);
    const k = height / 0.62;
    mesh(root, core, depositMaterial(type, true), [0, 0.48 * k, 0], [0.17, 0.23, -0.11], [0.44 * k, 0.38 * k, 0.43 * k]);
    const layer = (cracked) => {
      const l = source.clone(true);
      l.position.set(-center.x * scale, -bounds.min.y * scale, -center.z * scale);
      l.scale.multiplyScalar(scale);
      l.traverse((n) => { if (n.isMesh) { n.geometry = n.geometry.clone(); n.material = cracked ? crackMaterial(type, 1) : depositMaterial(type, false); if (cracked) n.renderOrder = 2; } });
      return l;
    };
    root.add(layer(false));
    overlay.add(layer(true));
  } else {
    const k = height / 0.62;
    mesh(root, core, depositMaterial(type, true), [0, 0.38 * k, 0], [0.2, 0.4, 0.1], [0.42 * k, 0.38 * k, 0.39 * k]);
    mesh(root, core.clone(), depositMaterial(type, false), [0, 0.38 * k, 0], [0.2, 0.4, 0.1], [0.46 * k, 0.56 * k, 0.42 * k]);
    mesh(overlay, core.clone(), crackMaterial(type, 1), [0, 0.38 * k, 0], [0.2, 0.4, 0.1], [0.47 * k, 0.57 * k, 0.43 * k]);
  }
  overlay.visible = false;
  root.add(overlay);
  root.userData.setStage = (stage) => {
    overlay.visible = stage > 0 && stage < 4;
    if (overlay.visible) { const m = crackMaterial(type, stage); overlay.traverse((n) => { if (n.isMesh) n.material = m; }); }
  };
  return root;
}

/* ------------------------------------------------------------------ */
/* Переработчик                                                        */
/* ------------------------------------------------------------------ */

// локальные координаты модели (до масштаба)
export const RECYCLER = {
  scale: 1.35,
  screen: { x: 0.19, y: 0.68, z: 0.53, w: 0.74, h: 0.69 },
  funnel: { x0: -0.43, x1: 0.43, z0: -0.12, z1: 0.44, y0: 1.1, y1: 1.55 },
  slot: [-0.4, 0.3, 0.62],
  showcase: [0.19, 1.85, 0.3],
  colliders: [[1.32, 1.1, 0.94, 0, 0.55, 0]],
};

export function buildRecycler() {
  const g = new THREE.Group();
  const frame = material('recycler-frame', '#5d676b', 0.58, 0.28);
  const shell = material('recycler-shell', '#899396', 0.52, 0.22);
  const inner = material('recycler-inner', '#252c2f', 0.62, 0.16);
  const roller = material('recycler-roller', '#626c70', 0.4, 0.58);
  const tooth = material('recycler-tooth', '#aab2b3', 0.34, 0.48);
  const coin = material('recycler-coin', '#c39a43', 0.3, 0.68);
  box(g, [1.32, 0.14, 0.94], [0, 0.07, 0], mats.dark);
  box(g, [0.4, 0.94, 0.82], [-0.4, 0.61, 0], frame);
  box(g, [0.4, 0.94, 0.82], [0.4, 0.61, 0], frame);
  box(g, [1.2, 0.94, 0.08], [0, 0.61, -0.37], frame);
  box(g, [1.14, 0.82, 0.055], [0, 0.62, 0.43], shell);
  for (const x of [-0.55, 0.55]) { box(g, [0.055, 0.84, 0.065], [x, 0.61, 0.475], mats.steelLight); box(g, [0.1, 0.13, 0.95], [x, 0.145, 0], frame); }
  box(g, [0.4, 0.09, 0.82], [-0.4, 1.105, 0], frame); box(g, [0.4, 0.09, 0.82], [0.4, 1.105, 0], frame);
  box(g, [0.4, 0.09, 0.38], [0, 1.105, -0.26], frame); box(g, [0.4, 0.09, 0.24], [0, 1.105, 0.33], frame);
  const funnelMat = new THREE.MeshStandardMaterial({ color: '#899497', roughness: 0.42, metalness: 0.3, side: THREE.DoubleSide });
  const face = (a, b, c, d) => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute([...a, ...b, ...c, ...a, ...c, ...d], 3));
    geo.computeVertexNormals();
    mesh(g, geo, funnelMat);
  };
  face([-0.43, 1.43, 0.44], [0.43, 1.43, 0.44], [0.17, 1.105, 0.18], [-0.17, 1.105, 0.18]);
  face([0.43, 1.43, -0.12], [0.43, 1.43, 0.44], [0.17, 1.105, 0.18], [0.17, 1.105, -0.04]);
  face([-0.43, 1.43, 0.44], [-0.43, 1.43, -0.12], [-0.17, 1.105, -0.04], [-0.17, 1.105, 0.18]);
  face([0.43, 1.43, -0.12], [-0.43, 1.43, -0.12], [-0.17, 1.105, -0.04], [0.17, 1.105, -0.04]);
  for (const z of [-0.12, 0.44]) box(g, [0.9, 0.04, 0.055], [0, 1.43, z], mats.steelLight);
  for (const x of [-0.43, 0.43]) box(g, [0.055, 0.04, 0.56], [x, 1.43, 0.16], mats.steelLight);
  box(g, [0.025, 0.34, 0.26], [-0.19, 0.91, 0.07], inner); box(g, [0.025, 0.34, 0.26], [0.19, 0.91, 0.07], inner);
  box(g, [0.36, 0.025, 0.3], [0, 0.72, 0.07], inner);
  const toothGeo = new THREE.BoxGeometry(0.026, 0.022, 0.038);
  g.userData.rollers = [];
  for (const x of [-0.065, 0.065]) {
    const r = new THREE.Group(); r.position.set(x, 0.87, 0.07); g.add(r);
    cylinder(r, 0.067, 0.067, 0.24, [0, 0, 0], roller, 12, [Math.PI / 2, 0, 0]);
    for (let i = 0; i < 8; i++) { const a = i * Math.PI / 4; for (const z of [-0.035, 0.035, 0.105]) mesh(r, toothGeo, tooth, [Math.cos(a) * 0.067, Math.sin(a) * 0.067, z - 0.07], [0, 0, a]); }
    g.userData.rollers.push(r);
  }
  box(g, [0.82, 0.76, 0.055], [0.19, 0.68, 0.49], material('recycler-bezel', '#30383b', 0.46, 0.16));
  labelPlane(g, 'ВЫДАЧА', [-0.4, 0.465, 0.51], [0.4, 0.125]);
  box(g, [0.38, 0.035, 0.3], [-0.4, 0.17, 0.52], frame); box(g, [0.38, 0.14, 0.035], [-0.4, 0.245, 0.375], frame);
  box(g, [0.035, 0.11, 0.3], [-0.59, 0.225, 0.52], shell); box(g, [0.035, 0.11, 0.3], [-0.21, 0.225, 0.52], shell);
  for (const [x, y, z] of [[-0.5, 0.245, 0.47], [-0.4, 0.245, 0.54], [-0.3, 0.245, 0.47]]) {
    cylinder(g, 0.042, 0.042, 0.018, [x, y, z], coin, 12, [Math.PI / 2, 0, 0]);
  }
  return g;
}

/* ------------------------------------------------------------------ */
/* Каталог предметов                                                   */
/* ------------------------------------------------------------------ */


// Камера-планшет: экран с кнопками смотрит в +Z, объектив сзади (-Z). Размер 0.34 x 0.30 м.
export const CAMERA_TABLET = { w: 0.34, h: 0.30, prev: [0.30, 0.169, 0.0, 0.0555], panel: [0.30, 0.108, 0.0, -0.086] };
function makeCameraTablet() {
  const g = new THREE.Group();
  const body = new THREE.MeshStandardMaterial({ color: '#2b3036', roughness: 0.6, metalness: 0.3 });
  const rim = new THREE.MeshStandardMaterial({ color: '#4a5159', roughness: 0.5, metalness: 0.4 });
  const glass = new THREE.MeshStandardMaterial({ color: '#10222f', roughness: 0.1, metalness: 0.6 });
  const b = new THREE.Mesh(new THREE.BoxGeometry(CAMERA_TABLET.w, CAMERA_TABLET.h, 0.022), body);
  g.add(b);
  const frame = new THREE.Mesh(new THREE.BoxGeometry(CAMERA_TABLET.w + 0.01, CAMERA_TABLET.h + 0.01, 0.012), rim);
  frame.position.z = -0.002; g.add(frame);
  const lens = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.052, 0.04, 20), rim);
  lens.rotation.x = Math.PI / 2; lens.position.set(0.09, 0.07, -0.03); g.add(lens);
  const lg = new THREE.Mesh(new THREE.CylinderGeometry(0.034, 0.034, 0.01, 20), glass);
  lg.rotation.x = Math.PI / 2; lg.position.set(0.09, 0.07, -0.052); g.add(lg);
  const flash = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.02, 0.01), rim);
  flash.position.set(0.0, 0.1, -0.014); g.add(flash);
  const led = new THREE.Mesh(new THREE.SphereGeometry(0.008, 8, 6), new THREE.MeshBasicMaterial({ color: '#5a2a2a' }));
  led.position.set(-0.14, 0.135, 0.013); led.name = 'rec-led'; g.add(led);
  return g;
}

export const ITEM_DEFS = {
  woodPick: { name: 'Деревянная кирка', price: 60, scale: 0.65, radius: 0.12, grip: [0, -0.1, 0], hold: [0, 0.55, -0.83], tool: 'pick', tier: 'wood', tips: [[-0.62, 0.25, 0], [0.62, 0.25, 0]], build: () => makePick(false) },
  ironPick: { name: 'Железная кирка', price: 180, scale: 0.65, radius: 0.12, grip: [0, -0.1, 0], hold: [0, 0.55, -0.83], tool: 'pick', tier: 'iron', tips: [[-0.62, 0.25, 0], [0.62, 0.25, 0]], build: () => makePick(true) },
  axe: { name: 'Топор', price: 220, scale: 0.7, radius: 0.12, grip: [0, -0.12, 0], hold: [0, 0.55, -0.83], tool: 'axe', tier: 'axe', tips: [[0.3, 0.36, 0], [0.26, 0.5, 0], [0.26, 0.22, 0]], build: makeAxe },
  chainsaw: { name: 'Бензопила', price: 750, scale: 0.6, radius: 0.13, grip: [-0.22, 0.2, 0], holdX: true, tool: 'chainsaw', tier: 'chainsaw', tips: [[0.2, 0.02, 0], [0.35, 0.02, 0], [0.5, 0.02, 0], [0.68, 0.02, 0]], build: makeChainsaw },
  dynamite: { name: 'Динамит', price: 90, scale: 0.75, radius: 0.07, grip: [0, -0.06, 0], hold: [0, 0.8, -0.6], tool: 'dynamite', fuseTip: [0.106, 0.42, 0.025], button: [-0.034, 0.29, 0], build: makeDynamite },
  backpack: { name: 'Мешок для руды', price: 350, scale: 0.9, radius: 0.22, tool: 'backpack', build: makeBackpack },
  camera: { name: 'Камера', price: 0, scale: 1, radius: 0.18, grip: [0, 0, 0], tool: 'camera', build: makeCameraTablet },
};
export const SHOP_ORDER = ['woodPick', 'ironPick', 'backpack', 'dynamite', 'axe', 'chainsaw'];
export const SPAWNABLE_ITEMS = ['woodPick', 'ironPick', 'axe', 'chainsaw', 'dynamite', 'backpack'];

export function buildItemModel(id) {
  const def = ITEM_DEFS[id];
  const g = new THREE.Group();
  const m = def.build();
  g.add(m);
  g.scale.setScalar(def.scale);
  return g;
}

/* ------------------------------------------------------------------ */
/* Формы столкновений: наборы сфер [x, y, z, r] в координатах модели    */
/* (до масштаба def.scale). Повторяют силуэт модели.                    */
/* ------------------------------------------------------------------ */
const pickShape = () => [
  [0, -0.4, 0, 0.055], [0, -0.2, 0, 0.05], [0, 0, 0, 0.05], [0, 0.2, 0, 0.05], [0, 0.4, 0, 0.06],
  [-0.6, 0.27, 0, 0.07], [-0.45, 0.36, 0, 0.07], [-0.3, 0.43, 0, 0.07], [-0.15, 0.48, 0, 0.07], [0, 0.5, 0, 0.08],
  [0.15, 0.48, 0, 0.07], [0.3, 0.43, 0, 0.07], [0.45, 0.36, 0, 0.07], [0.6, 0.27, 0, 0.07],
];
ITEM_DEFS.woodPick.shape = pickShape();
ITEM_DEFS.ironPick.shape = pickShape();
ITEM_DEFS.axe.shape = [
  [0, -0.45, 0, 0.055], [0, -0.25, 0, 0.05], [0, -0.05, 0, 0.05], [0, 0.15, 0, 0.05], [0, 0.35, 0, 0.07],
  [0.05, 0.36, 0, 0.11], [0.17, 0.36, 0, 0.1], [0.26, 0.28, 0, 0.07], [0.26, 0.44, 0, 0.07], [-0.08, 0.36, 0, 0.08],
];
ITEM_DEFS.chainsaw.shape = [
  [-0.32, 0.03, 0, 0.12], [-0.17, 0.03, 0, 0.12], [-0.02, 0.0, 0, 0.1],
  [0.12, 0.01, 0, 0.06], [0.24, 0.01, 0, 0.06], [0.36, 0.01, 0, 0.06], [0.48, 0.01, 0, 0.06], [0.6, 0.01, 0, 0.06], [0.7, 0.01, 0, 0.06],
  [-0.3, 0.22, 0, 0.05], [-0.12, 0.26, 0, 0.05], [0.03, 0.2, 0, 0.05], [-0.34, -0.12, 0, 0.05], [-0.1, -0.2, 0, 0.05],
];
ITEM_DEFS.camera.shape = [[0, 0, 0, 0.1], [0.11, 0.09, 0, 0.06], [-0.11, 0.09, 0, 0.06], [0.11, -0.09, 0, 0.06], [-0.11, -0.09, 0, 0.06]];
ITEM_DEFS.dynamite.shape = [[0, -0.19, 0, 0.075], [0, -0.06, 0, 0.075], [0, 0.07, 0, 0.075], [0, 0.2, 0, 0.075]];
ITEM_DEFS.backpack.shape = [[0, -0.18, 0, 0.2], [0, 0.04, 0, 0.2], [0, 0.22, 0, 0.18]];
