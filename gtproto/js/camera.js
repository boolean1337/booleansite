// Камера для записи видео: первое лицо, третье лицо, селфи и свободная камера,
// которую можно взять рукой (хват) и оставить висеть в воздухе.
// Картинка рисуется вторым рендерером в отдельный canvas и пишется через MediaRecorder,
// поэтому запись работает и в VR, и на десктопе.

export const CAM_MODES = ['Первое лицо', 'Третье лицо', 'Селфи', 'Свободная'];
export const CAM_RES = [[640, 360], [1280, 720], [1920, 1080]];

export function createCameraSystem(ctx) {
  const { THREE, scene, camera, headWorld, hands, keys, playSound, haptic } = ctx;
  const C = {
    mode: 0, facing: 'rear', fov: 70, smooth: 0.5, res: 1, rec: false, preview: true,
    recTime: 0, err: '', tpDist: 2.2, tpHeight: 0.45, held: -1, files: 0,
  };
  const UP = new THREE.Vector3(0, 1, 0);
  const v1 = new THREE.Vector3(), v2 = new THREE.Vector3(), v3 = new THREE.Vector3();
  const q1 = new THREE.Quaternion(), q2 = new THREE.Quaternion();
  const m1 = new THREE.Matrix4();
  const ROT_PI = new THREE.Quaternion().setFromAxisAngle(UP, Math.PI);

  /* ---------- модель камеры (свободный режим) ---------- */
  const body = new THREE.Group();
  const dark = new THREE.MeshBasicMaterial({ color: 0x23272b });
  const mid = new THREE.MeshBasicMaterial({ color: 0x3d444b });
  const box = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.1, 0.07), dark); body.add(box);
  const lens = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.036, 0.05, 14), mid);
  lens.rotation.x = Math.PI / 2; lens.position.z = -0.055; body.add(lens);
  const glass = new THREE.Mesh(new THREE.CircleGeometry(0.024, 14), new THREE.MeshBasicMaterial({ color: 0x1b3a52 }));
  glass.position.z = -0.081; glass.rotation.y = Math.PI; body.add(glass);
  const led = new THREE.Mesh(new THREE.SphereGeometry(0.008, 8, 6), new THREE.MeshBasicMaterial({ color: 0x6b2a2a }));
  led.position.set(0.058, 0.042, -0.02); body.add(led);
  body.position.set(0, -1000, 0);
  scene.add(body);

  /* экран предпросмотра */
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.16, 0.09), new THREE.MeshBasicMaterial({ color: 0x101214, side: THREE.DoubleSide }));
  screen.visible = false;
  scene.add(screen);

  /* ---------- вторичный рендерер ---------- */
  let rr = null, rcam = null, rtex = null, rec = null, chunks = [], pending = [], pip = null;
  let hudEl = null;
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

  /* ---------- запись ---------- */
  function pickMime() {
    for (const m of ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4']) {
      try { if (MediaRecorder.isTypeSupported(m)) return m; } catch (e) { /* нет */ }
    }
    return '';
  }
  function startRec() {
    if (C.rec) return;
    if (!ensureRenderer()) return;
    try {
      const stream = rr.domElement.captureStream(30);
      const mime = pickMime();
      rec = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: C.res === 2 ? 10e6 : 6e6 } : undefined);
      chunks = [];
      rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
      const ext = (rec.mimeType || mime || 'video/webm').includes('mp4') ? 'mp4' : 'webm';
      const type = rec.mimeType || mime || 'video/webm';
      rec.onstop = () => {
        const blob = new Blob(chunks, { type });
        chunks = [];
        pending.push({ blob, name: 'ape-run-' + new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19) + '.' + ext });
        C.files = pending.length;
        flush(false);
      };
      rec.start(500);
      C.rec = true; C.recTime = 0; C.err = '';
      led.material.color.set(0xb04040);
      haptic && haptic(0, 0.4, 60); haptic && haptic(1, 0.4, 60);
      playSound && playSound('click', 0.3);
    } catch (e) { C.err = String(e && e.message || e); C.rec = false; }
  }
  function stopRec() {
    if (!C.rec) return;
    C.rec = false;
    led.material.color.set(0x6b2a2a);
    try { rec.stop(); } catch (e) { C.err = String(e && e.message || e); }
    haptic && haptic(0, 0.3, 40); haptic && haptic(1, 0.3, 40);
    playSound && playSound('click', 0.3);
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

  /* ---------- свободная камера: хват рукой ---------- */
  const free = { pos: new THREE.Vector3(0, -1000, 0), quat: new THREE.Quaternion(), placed: false, off: new THREE.Vector3(), offQ: new THREE.Quaternion(), trigPrev: false };
  function placeFront() {
    v1.set(0, 0, -1).applyQuaternion(camera.quaternion); v1.y = 0;
    if (v1.lengthSq() < 1e-4) v1.set(0, 0, -1);
    v1.normalize();
    free.pos.copy(headWorld).addScaledVector(v1, 1.6); free.pos.y = headWorld.y - 0.1;
    if (C.facing === 'front') {
      m1.lookAt(free.pos, headWorld, UP); free.quat.setFromRotationMatrix(m1).multiply(ROT_PI);
    } else {
      m1.lookAt(free.pos, v2.copy(free.pos).add(v1), UP); free.quat.setFromRotationMatrix(m1);
    }
    free.placed = true; C.mode = 3;
  }
  function setFacing(f) {
    if (f === C.facing) return;
    C.facing = f;
    if (free.placed) free.quat.multiply(ROT_PI); // экран остаётся с той стороны, куда смотрит оператор
  }
  // вызывается до обычной обработки хватов
  function preUpdate(dt) {
    if (C.mode !== 3 || !free.placed) { C.held = -1; return; }
    for (let h = 0; h < 2; h++) {
      const H = hands[h];
      if (!H.tracked) { if (C.held === h) C.held = -1; continue; }
      if (C.held === h) {
        H.grabCd = 0.3;
        if (H.squeeze < 0.2) { C.held = -1; continue; }
        free.pos.copy(free.off).applyQuaternion(H.quat).add(H.world);
        free.quat.copy(H.quat).multiply(free.offQ);
        const trig = H.trigger > 0.8;
        if (trig && !free.trigPrev) toggleRec();
        free.trigPrev = trig;
      } else if (C.held < 0 && !H.grab && !H.item && !H.itemGrabbing && H.squeeze > 0.6 && (H.sqPrevCam || 0) <= 0.6 && H.grabCd <= 0) {
        if (H.world.distanceTo(free.pos) < 0.22) {
          C.held = h; H.grabCd = 0.3; free.trigPrev = H.trigger > 0.8;
          q1.copy(H.quat).invert();
          free.off.copy(free.pos).sub(H.world).applyQuaternion(q1);
          free.offQ.copy(q1).multiply(free.quat);
          haptic && haptic(h, 0.3, 40);
        }
      }
      H.sqPrevCam = H.squeeze;
    }
  }

  /* ---------- расчёт позы камеры записи ---------- */
  const pos = new THREE.Vector3(), quat = new THREE.Quaternion();
  let inited = false, lastMode = -1;
  const tp = new THREE.Vector3(), tq = new THREE.Quaternion();
  function targetPose(outP, outQ) {
    const mode = C.mode;
    v1.set(0, 0, -1).applyQuaternion(camera.quaternion); v1.y = 0;
    if (v1.lengthSq() < 1e-4) v1.set(0, 0, -1);
    v1.normalize();
    if (mode === 0) {
      outQ.copy(camera.quaternion);
      outP.copy(headWorld).addScaledVector(v2.set(0, 0, -1).applyQuaternion(camera.quaternion), 0.1);
    } else if (mode === 1) {
      outP.copy(headWorld).addScaledVector(v1, -C.tpDist); outP.y += C.tpHeight;
      m1.lookAt(outP, v3.copy(headWorld).addScaledVector(v1, 1.5), UP); outQ.setFromRotationMatrix(m1);
    } else if (mode === 2) {
      outP.copy(headWorld).addScaledVector(v1, 0.85); outP.y += 0.05;
      m1.lookAt(outP, headWorld, UP); outQ.setFromRotationMatrix(m1);
    } else {
      outP.copy(free.pos);
      outQ.copy(free.quat);
      // задняя камера смотрит по -Z корпуса, фронтальная по +Z (в сторону экрана)
      if (C.facing === 'front') outQ.multiply(ROT_PI);
    }
  }

  let acc = 0, previewAcc = 0;
  function update(dt) {
    // клавиши (десктоп)
    if (keys.KeyC && !keys._c) { C.mode = (C.mode + 1) % 4; if (C.mode === 3 && !free.placed) placeFront(); }
    if (keys.KeyR && !keys._r) toggleRec();
    if (keys.KeyV && !keys._v) placeFront();
    keys._c = !!keys.KeyC; keys._r = !!keys.KeyR; keys._v = !!keys.KeyV;

    // корпус камеры
    body.visible = C.mode === 3 && free.placed;
    if (body.visible) { body.position.copy(free.pos); body.quaternion.copy(free.quat); }
    if (C.rec) C.recTime += dt;

    if (!C.rec && !C.preview) { screen.visible = false; if (pip) pip.style.display = 'none'; if (hudEl) hudEl.style.display = 'none'; return; }
    if (!ensureRenderer()) return;

    targetPose(tp, tq);
    if (!inited || C.mode !== lastMode) { pos.copy(tp); quat.copy(tq); inited = true; lastMode = C.mode; }
    const k = 40 + (1.2 - 40) * C.smooth;
    const a = 1 - Math.exp(-k * dt);
    if (C.mode !== 0) pos.lerp(tp, a); else pos.copy(tp);
    quat.slerp(tq, a);

    // экран предпросмотра: на корпусе (свободный режим) или над левой рукой
    screen.visible = C.preview;
    if (C.preview) {
      if (C.mode === 3 && free.placed) {
        screen.position.copy(v1.set(0, 0.0, 0.037)).applyQuaternion(free.quat).add(free.pos);
        screen.quaternion.copy(free.quat);
        screen.scale.setScalar(0.75);
        if (C.facing === 'front') screen.quaternion.copy(free.quat);
      } else {
        const H = hands[0];
        screen.position.set(0.0, 0.1, -0.12).applyQuaternion(H.quat).add(H.world);
        v2.copy(headWorld).sub(screen.position); m1.lookAt(screen.position, headWorld, UP); screen.quaternion.setFromRotationMatrix(m1);
        screen.scale.setScalar(1.3);
        screen.visible = C.preview && H.tracked;
      }
    }
    if (pip) pip.style.display = (C.preview && !ctx.isXR()) ? '' : 'none';
    if (hudEl) { hudEl.style.display = C.rec && !ctx.isXR() ? '' : 'none'; hudEl.textContent = 'REC ' + fmt(C.recTime); }

    // кадры: 30 в секунду при записи, 15 для превью
    acc += dt;
    const need = C.rec ? 1 / 30 : 1 / 15;
    if (acc >= need) { acc = 0; needRender = true; }
  }
  let needRender = false;
  const fmt = (t) => { const s = Math.floor(t); return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0'); };

  // вызывается после основной отрисовки кадра
  function render(hide) {
    if (!rr || !needRender) return;
    needRender = false;
    rcam.fov = C.fov; rcam.updateProjectionMatrix();
    rcam.position.copy(pos); rcam.quaternion.copy(quat);
    const wasBody = body.visible, wasScreen = screen.visible;
    body.visible = false; screen.visible = false;
    const hidden = [];
    for (const o of hide || []) { hidden.push([o, o.visible]); o.visible = false; }
    const headWas = ctx.avatar.head.visible;
    ctx.avatar.setHeadVisible(C.mode !== 0);
    try { rr.render(scene, rcam); } catch (e) { C.err = String(e && e.message || e); }
    ctx.avatar.setHeadVisible(headWas);
    for (const [o, v] of hidden) o.visible = v;
    body.visible = wasBody; screen.visible = wasScreen;
    if (C.preview && rtex) rtex.needsUpdate = true;
  }

  function dispose() { stopRec(); }
  return {
    C, preUpdate, update, render, toggleRec, startRec, stopRec, placeFront, setFacing, applyRes, flush,
    fmt, body, screen, isHeld: () => C.held >= 0,
    cycleMode: (d) => { C.mode = (C.mode + d + 4) % 4; if (C.mode === 3 && !free.placed) placeFront(); },
    dispose,
  };
}
