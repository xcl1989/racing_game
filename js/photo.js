import { Euler, MathUtils, Vector3 } from 'three';

// P39: session-only camera. The driving loop stays suspended until the dialog closes.
export function createPhoto({ camera, scene, renderer, composer, game, player, motionPreference, prepare, restore, render }) {
  const $ = id => document.getElementById(id);
  const panel = $('photo'), view = $('viewfinder'), info = $('photo-info');
  const mm = $('lens-mm'), aperture = $('lens-f'), focus = $('lens-m');
  const play = $('photo-play'), dof = $('photo-dof');
  const keys = new Set(), path = [], angles = new Euler(0, 0, 0, 'YXZ');
  const pose = () => ({ position: camera.position.clone(), rotation: camera.quaternion.clone(), fov: camera.fov });
  let saved, home, drag, pass, dirty, time = null;

  function apply(a, b = a, t = 0) {
    camera.position.lerpVectors(a.position, b.position, t);
    camera.quaternion.slerpQuaternions(a.rotation, b.rotation, t);
    camera.fov = MathUtils.lerp(a.fov, b.fov, t);
    camera.updateProjectionMatrix();
    mm.value = camera.getFocalLength();
    mm.nextElementSibling.value = `${mm.value} mm`;
    dirty = true;
  }
  function syncOptics() {
    aperture.nextElementSibling.value = `f/${+aperture.value / 10}`;
    focus.nextElementSibling.value = `${focus.value} m`;
    if (pass) {
      pass.uniforms.focus.value = +focus.value;
      pass.uniforms.aperture.value = .004 * (+mm.value / 35) / +aperture.value;
    }
  }
  function invalidate() { dirty = true; }
  function stop() {
    time = null;
    play.textContent = '播放';
    play.disabled = path.length < 2 || motionPreference.matches;
    info.textContent = `${path.length}/8 机位` + (motionPreference.matches ? ' · 减少动态效果，已停用播放' : ' · 每段 3 秒');
  }
  function open() {
    if (panel.open || !['paused', 'finished'].includes(game.state)) return;
    saved = { ...pose(), near: camera.near, visible: player.group.visible };
    prepare();
    if (!saved.visible) {
      camera.position.copy(player.pos).add(new Vector3(6 * Math.sin(player.yaw), 2.5, 6 * Math.cos(player.yaw)));
      camera.lookAt(player.pos.x, player.pos.y + 1, player.pos.z);
    }
    home = pose();
    focus.value = Math.round(camera.position.distanceTo(player.pos));
    apply(home);
    stop();
    panel.showModal();
  }
  function close() {
    if (!panel.open) return;
    if (pass) {
      composer.removePass(pass);
      pass.dispose();
      pass = null;
    }
    dof.setAttribute('aria-pressed', 'false');
    player.group.visible = saved.visible;
    camera.near = saved.near;
    apply(saved);
    keys.clear();
    drag = null;
    path.length = 0;
    panel.close();
    restore?.();
  }
  $('pause-photo').onclick = $('result-photo').onclick = open;
  $('photo-exit').onclick = close;
  panel.oncancel = e => { e.preventDefault(); close(); };
  motionPreference.addEventListener('change', stop);
  window.addEventListener('resize', () => { dirty = true; });
  window.addEventListener('blur', () => { keys.clear(); drag = null; });
  window.addEventListener('keydown', e => {
    if (!panel.open) return;
    e.stopImmediatePropagation();
    if (e.key === 'Escape') { e.preventDefault(); if (!e.repeat) close(); }
    else if (/^[wasdqe]$/i.test(e.key) && !e.metaKey && !e.ctrlKey) {
      stop(); keys.add(e.key.toLowerCase());
    }
  }, true);
  window.addEventListener('keyup', e => keys.delete(e.key.toLowerCase()));
  for (const button of panel.querySelectorAll('[data-fly]')) {
    button.onpointerdown = e => {
      stop(); button.setPointerCapture(e.pointerId); keys.add(button.dataset.fly);
    };
    button.onlostpointercapture = () => keys.delete(button.dataset.fly);
  }
  view.onpointerdown = e => {
    stop(); view.setPointerCapture(e.pointerId); drag = e;
  };
  view.onlostpointercapture = () => { drag = null; };
  view.onpointermove = e => {
    if (drag?.pointerId !== e.pointerId) return;
    angles.setFromQuaternion(camera.quaternion, 'YXZ');
    angles.y -= (e.clientX - drag.clientX) * .004;
    angles.x = MathUtils.clamp(angles.x - (e.clientY - drag.clientY) * .004, -1.55, 1.55);
    camera.quaternion.setFromEuler(angles);
    drag = e;
    dirty = true;
  };
  mm.oninput = () => {
    stop(); camera.setFocalLength(+mm.value); mm.nextElementSibling.value = `${mm.value} mm`; invalidate();
  };
  focus.oninput = aperture.oninput = invalidate;
  dof.onclick = async () => {
    dof.disabled = true;
    const session = saved;
    try {
      if (!pass) {
        const { BokehPass } = await import('three/addons/postprocessing/BokehPass.js');
        if (!panel.open || session !== saved) return;
        pass = new BokehPass(scene, camera, { maxblur: .012 });
        composer.insertPass(pass, composer.passes.length - 1);
      } else pass.enabled = !pass.enabled;
      dof.setAttribute('aria-pressed', String(pass.enabled));
      invalidate();
    } catch { info.textContent = '景深加载失败，请重试'; }
    finally { dof.disabled = false; }
  };
  $('photo-reset').onclick = () => { stop(); apply(home); };
  $('photo-add').onclick = () => { if (path.length < 8) path.push(pose()); stop(); };
  $('photo-clear').onclick = () => { path.length = 0; stop(); };
  play.onclick = () => {
    if (time !== null || motionPreference.matches) return stop();
    keys.clear(); time = 0; play.textContent = '停止';
  };
  function draw() {
    syncOptics();
    render();
    dirty = false;
  }
  $('photo-save').onclick = () => {
    // Read immediately after rendering: the WebGL drawing buffer is not preserved.
    draw();
    renderer.domElement.toBlob(blob => {
      if (!blob) { info.textContent = '导出失败'; return; }
      const link = document.createElement('a');
      link.download = `NEON-RUSH-${Date.now()}.png`;
      link.href = URL.createObjectURL(blob);
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    }, 'image/png');
  };
  function frame(dt) {
    if (time !== null) {
      time += dt / 3;
      const i = Math.min(Math.floor(time), path.length - 2);
      apply(path[i], path[i + 1], MathUtils.smoothstep(time - i, 0, 1));
      if (time >= path.length - 1) stop();
    } else if (keys.size) {
      dt = Math.min(dt, .05);
      camera.translateX((keys.has('d') - keys.has('a')) * dt * 7);
      camera.translateZ((keys.has('s') - keys.has('w')) * dt * 7);
      camera.position.y += (keys.has('e') - keys.has('q')) * dt * 5;
      dirty = true;
    }
    if (dirty) draw();
  }
  return { get active() { return panel.open; }, frame };
}
