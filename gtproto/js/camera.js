// Камера для записи видео. Физический предмет-планшет (создаётся из дев-меню), на нём
// экран предпросмотра и кнопки (ФОВ, СМУЗ, СТАРТ/СТОП, режим). Режимы:
//   Первое лицо - пишет из головы игрока (планшет остаётся в руке/в мире);
//   Третье лицо / Селфи - сам планшет летает за игроком как объект и пишет со своей позиции;
//   Свободная - пишет с того места, где планшет (в руке, брошенный или закреплённый).
// Картинка рисуется вторым рендерером в отдельный canvas и пишется через MediaRecorder вместе со звуком игры.

import { audioTapStream, attachMicToTap } from './common.js';

export const CAM_MODES = ['Первое лицо', 'Третье лицо', 'Селфи', 'Свободная'];
export const CAM_RES = [[640, 360], [1280, 720], [1920, 1080]];

export function createCameraSystem(ctx) {
  const { THREE, scene, camera, headWorld, keys, playSound, haptic } = ctx;
  const C = {
    mode: 0, fov: 70, smooth: 0.5, res: 1, rec: false, preview: true, mic: false,
    recTime: 0, err: '', tpDist: 2.2, tpHeight: 0.45, files: 0,
  };
  const UP = new THREE.Vector3(0, 1, 0);
  const v1 = new THREE.Vector3(), v2 = new THREE.Vector3(), v3 = new THREE.Vector3();
  const m1 = new THREE.Matrix4();
  let item = null;                    // предмет-планшет (из gameplay): { pos, mesh, held, ... }
  const sys = { requestSpawn: null, onChange: null };

  /* экран предпросмотра: ребёнок меша планшета */
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.30, 0.169), new THREE.MeshBasicMaterial({ color: 0x101214 }));
  screen.position.set(0, 0.0555, 0.0125);

  function setItem(it) {
    if (item === it) return;
    if (item) { item.follow = false; screen.removeFromParent(); }
    item = it;
    if (item) { item.mesh.add(screen); lastMode = -1; }
    else if (C.rec && C.mode !== 0) { /* запись продолжается с головы */ }
    sys.onChange && sys.onChange();
  }
  const effMode = () => (item ? C.mode : 0);
  const itemQuat = (out) => out.copy(item.mesh.quaternion);

  /* ---------- вторичный рендерер ---------- */
  let rr = null, rcam = null, rtex = null, rec = null, chunks = [], pending = [], pip = null;
  let hudEl = null, micOff = null;
  function ensureRenderer() {
    if (rr) return true;
    try {
      const [w, h] = CAM_RES[C.res];
      rr = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
      rr.setPixelRatio(1); rr.setSize(w, h, false);
      rcam = new THREE.PerspectiveCamera(C.fov, w / h, 0.03, 600);
      rtex = new THREE.CanvasTexture(rr.domElement);
      rtex.colorSpace = THREE.SRGBColorSpace;
      screen.material.map = rtex; screen.material.color.set(0xffffff); screen.material.needsUpdate = true;
      pip = rr.domElement;
      pip.style.cssText = 'position:fixed;right:12px;bottom:12px;width:256px;height:144px;border:2px solid #444;background:#000;z-index:5;display:none';
      document.body.appendChild(pip);
      hudEl = document.createElement('div');
      hudEl.style.cssText = 'position:fixed;right:16px;bottom:162px;z-index:6;font:bold 14px sans-serif;color:#d98080;display:none';
      document.body.appendChild(hudEl);
      return true;
    } catch (e) { C.err = String(e && e.message || e); rr = null; return false; }
  }
  function applyRes() {
    if (!rr) return;
    const [w, h] = CAM_RES[C.res];
    rr.setSize(w, h, false); rcam.aspect = w / h; rcam.updateProjectionMatrix();
  }

  /* ---------- запись (видео + звук игры + опционально микрофон) ---------- */
  function pickMime() {
    for (const m of ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4']) {
      try { if (MediaRecorder.isTypeSupported(m)) return m; } catch (e) { /* нет */ }
    }
    return '';
  }
  function setLed(on) {
    const led = item && item.mesh.getObjectByName('rec-led');
    if (led) led.material.color.set(on ? 0xd04848 : 0x5a2a2a);
  }
  function startRec() {
    if (C.rec) return;
    if (!ensureRenderer()) return;
    try {
      const vs = rr.domElement.captureStream(30);
      const tracks = [...vs.getVideoTracks()];
      const as = audioTapStream();
      if (as) tracks.push(...as.getAudioTracks());
      const stream = new MediaStream(tracks);
      const mime = pickMime();
      rec = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: C.res === 2 ? 10e6 : 6e6, audioBitsPerSecond: 128000 } : undefined);
      chunks = [];
      rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
      const type = rec.mimeType || mime || 'video/webm';
      const ext = type.includes('mp4') ? 'mp4' : 'webm';
      rec.onstop = () => {
        const blob = new Blob(chunks, { type });
        chunks = [];
        pending.push({ blob, name: 'ape-run-' + new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19) + '.' + ext });
        C.files = pending.length;
        flush(false);
      };
      rec.start(500);
      C.rec = true; C.recTime = 0; C.err = '';
      setLed(true);
      if (C.mic && navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
        navigator.mediaDevices.getUserMedia({ audio: true }).then((ms) => attachMicToTap(ms)).then((off) => { if (C.rec) micOff = off; else off(); }).catch(() => { C.err = 'микрофон недоступен'; });
      }
      haptic && haptic(0, 0.4, 60); haptic && haptic(1, 0.4, 60);
      playSound && playSound('click', 0.3);
    } catch (e) { C.err = String(e && e.message || e); C.rec = false; }
    sys.onChange && sys.onChange();
  }
  function stopRec() {
    if (!C.rec) return;
    C.rec = false;
    setLed(false);
    if (micOff) { micOff(); micOff = null; }
    try { rec.stop(); } catch (e) { C.err = String(e && e.message || e); }
    haptic && haptic(0, 0.3, 40); haptic && haptic(1, 0.3, 40);
    playSound && playSound('click', 0.3);
    sys.onChange && sys.onChange();
  }
  // скачивание откладывается, пока идёт VR-сессия
  function flush(force) {
    if (!force && ctx.isXR()) return;
    while (pending.length) {
      const f = pending.shift();
      const url = URL.createObjectURL(f.blob);
      const a = document.createElement('a');
      a.href = url; a.download = f.name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
    C.files = pending.length;
  }
  const toggleRec = () => (C.rec ? stopRec() : startRec());

  /* ---------- позы ---------- */
  const flat = (out) => {   // устойчиво при взгляде вниз/вверх
    out.set(0, 0, -1).applyQuaternion(camera.quaternion);
    v3.set(0, 1, 0).applyQuaternion(camera.quaternion);
    const sg = out.y < 0 ? 1 : -1;
    out.x += sg * v3.x; out.z += sg * v3.z; out.y = 0;
    if (out.lengthSq() < 1e-6) out.set(0, 0, -1);
    return out.normalize();
  };
  const tp = new THREE.Vector3(), tq = new THREE.Quaternion();
  // куда должен лететь планшет в режимах 3-го лица и селфи
  function followTarget(outP, outQ) {
    flat(v1);
    if (C.mode === 1) {
      outP.copy(headWorld).addScaledVector(v1, -C.tpDist); outP.y += C.tpHeight;
      m1.lookAt(outP, v2.copy(headWorld).addScaledVector(v1, 1.5), UP);
    } else {
      outP.copy(headWorld).addScaledVector(v1, 0.85); outP.y += 0.05;
      m1.lookAt(outP, headWorld, UP);
    }
    outQ.setFromRotationMatrix(m1);
  }

  // записывающая камера
  const pos = new THREE.Vector3(), quat = new THREE.Quaternion();
  let inited = false, lastMode = -1;
  const smoothA = (dt) => 1 - Math.exp(-(40 + (1.2 - 40) * C.smooth) * dt);

  let acc = 0, needRender = false;
  const fmt = (t) => { const s = Math.floor(t); return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0'); };

  function update(dt) {
    if (keys.KeyC && !keys._c) cycleMode(1);
    if (keys.KeyR && !keys._r) toggleRec();
    if (keys.KeyV && !keys._v && sys.requestSpawn) sys.requestSpawn();
    keys._c = !!keys.KeyC; keys._r = !!keys.KeyR; keys._v = !!keys.KeyV;
    if (C.rec) C.recTime += dt;

    const mode = effMode();
    // планшет следует за игроком (3-е лицо / селфи), пока его не держат
    if (item) {
      item.follow = (mode === 1 || mode === 2) && item.held < 0;
      if (item.follow) {
        followTarget(tp, tq);
        if (C.mode !== lastMode || !item.followInit) { item.followInit = true; if (item.pos.distanceTo(tp) > 6) { item.pos.copy(tp); item.mesh.quaternion.copy(tq); } }
        const a = smoothA(dt);
        item.pos.lerp(tp, a); item.mesh.quaternion.slerp(tq, a);
        item.vel.set(0, 0, 0); item.spin.set(0, 0, 0); item.sleep = 0;
      } else item.followInit = false;
    }

    if (!C.rec && !C.preview) { screen.visible = false; if (pip) pip.style.display = 'none'; if (hudEl) hudEl.style.display = 'none'; return; }
    // превью рисуем только когда планшет рядом (или идёт запись / десктоп)
    const near = !!item && (ctx.isXR() ? item.pos.distanceTo(headWorld) < 4 : true);
    if (!C.rec && !near) { screen.visible = false; if (pip) pip.style.display = 'none'; if (hudEl) hudEl.style.display = 'none'; return; }
    if (!ensureRenderer()) return;

    // поза записи
    if (mode === 0) { tp.copy(headWorld).addScaledVector(v2.set(0, 0, -1).applyQuaternion(camera.quaternion), 0.1); tq.copy(camera.quaternion); }
    else { tp.copy(item.pos).addScaledVector(v2.set(0, 0, -0.06).applyQuaternion(item.mesh.quaternion), 1); tq.copy(item.mesh.quaternion); }
    if (!inited || C.mode !== lastMode) { pos.copy(tp); quat.copy(tq); inited = true; lastMode = C.mode; }
    const a = smoothA(dt);
    if (mode === 0) pos.copy(tp); else if (mode === 3) pos.lerp(tp, a); else pos.copy(tp);
    if (mode === 1 || mode === 2) quat.copy(tq); else quat.slerp(tq, a);

    screen.visible = C.preview && !!item;
    if (pip) pip.style.display = (C.preview && !ctx.isXR() && item) ? '' : 'none';
    if (hudEl) { hudEl.style.display = C.rec && !ctx.isXR() ? '' : 'none'; hudEl.textContent = 'REC ' + fmt(C.recTime); }

    acc += dt;
    const need = C.rec ? 1 / 30 : 1 / 12;
    if (acc >= need) { acc = 0; needRender = true; }
  }

  // вызывается после основной отрисовки кадра
  function render(hide) {
    if (!rr || !needRender) return;
    needRender = false;
    rcam.fov = C.fov; rcam.updateProjectionMatrix();
    rcam.position.copy(pos); rcam.quaternion.copy(quat);
    const wasScreen = screen.visible, wasItem = item ? item.mesh.visible : true;
    screen.visible = false; if (item) item.mesh.visible = false;
    const hidden = [];
    for (const o of hide || []) { hidden.push([o, o.visible]); o.visible = false; }
    const av = ctx.avatar, headWas = av.headVis;
    av.setHeadVisible(effMode() !== 0);
    try { rr.render(scene, rcam); } catch (e) { C.err = String(e && e.message || e); }
    av.setHeadVisible(headWas);
    for (const [o, v] of hidden) o.visible = v;
    screen.visible = wasScreen; if (item) item.mesh.visible = wasItem;
    if (C.preview && rtex) rtex.needsUpdate = true;
  }

  function cycleMode(d) { C.mode = (C.mode + d + 4) % 4; if (item) { item.followInit = false; } sys.onChange && sys.onChange(); }
  function setFov(v) { C.fov = Math.max(30, Math.min(110, Math.round(v))); sys.onChange && sys.onChange(); }
  function setSmooth(v) { C.smooth = Math.max(0, Math.min(1, Math.round(v * 10) / 10)); sys.onChange && sys.onChange(); }

  function dispose() { stopRec(); screen.removeFromParent(); }
  return {
    C, sys, update, render, toggleRec, startRec, stopRec, applyRes, flush, fmt, screen, setItem, cycleMode, setFov, setSmooth,
    hasItem: () => !!item, dispose,
    set requestSpawn(f) { sys.requestSpawn = f; }, set onChange(f) { sys.onChange = f; },
  };
}
