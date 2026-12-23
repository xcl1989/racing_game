import { cameraLabels, cameraHint } from './strings.js';
import * as THREE from 'three';
import { createCockpit } from './cockpit.js';
import { damp, angleDelta } from './steering.js';
import { SUN_OFFSET } from './environment.js';

export const EXTERIOR_NEAR = 0.5;
const $ = id => document.getElementById(id);

export function createDrivingCamera({ renderer, camera, scene, game, input, sun, weather, isShowroom }) {
  const { player } = game;
  function frameShowroom() {
    if (!isShowroom()) { camera.clearViewOffset(); return; }
    const w = innerWidth, h = innerHeight;
    const sideBySide = w > h && h <= 460;
    camera.setViewOffset(w, h, sideBySide ? -w * .21 : 0, sideBySide ? 0 : h * .10, w, h);
  }

  // ---- 触屏滑动转视角（不与虚拟按键冲突：只在画布空白处响应）---
  const look = { yaw: 0, pitch: 0, dragging: false, id: -1, lastX: 0, lastY: 0 };
  {
    const cv = renderer.domElement;
    cv.addEventListener('pointerdown', (e) => {
      if (look.dragging) return;
      look.dragging = true;
      look.id = e.pointerId;
      look.lastX = e.clientX;
      look.lastY = e.clientY;
    });
    window.addEventListener('pointermove', (e) => {
      if (!look.dragging || e.pointerId !== look.id) return;
      const dx = e.clientX - look.lastX, dy = e.clientY - look.lastY;
      look.lastX = e.clientX;
      look.lastY = e.clientY;
      look.yaw -= dx * 0.006;                                    // 横滑环绕
      look.pitch = Math.max(-0.3, Math.min(0.7, look.pitch + dy * 0.004)); // 纵滑俯仰
    });
    const endLook = (e) => { if (e.pointerId === look.id) look.dragging = false; };
    window.addEventListener('pointerup', endLook);
    window.addEventListener('pointercancel', endLook);
  }

  // ---- 驾驶相机 ----
  const camTarget = new THREE.Vector3();
  const camGoal = new THREE.Vector3();
  const FWD = new THREE.Vector3();
  const aim = new THREE.Vector3();
  let cameraMode = 0;
  let rearBlend = 0;
  let bank = 0;
  let camLead = 0;
  let camPitchCue = 0;
  let shutter = 0;
  const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
  let cockpit;
  const drivingView = () => !isShowroom() && $('bigMap').style.display === 'none' &&
    (game.state === 'running' || game.state === 'countdown');
  function cycleCamera() {
    if (!drivingView()) return;
    cameraMode = (cameraMode + 1) % cameraLabels.length;
    const label = cameraLabels[cameraMode];
    $('btn-camera').setAttribute('aria-label', cameraHint(label));
    game.toast(label, 700);
  }
  function recoverToRoad() {
    if (isShowroom() || $('bigMap').style.display !== 'none') return;
    if (game.recoverToRoad()) chaseYaw = null;
  }
  $('btn-camera').onclick = cycleCamera;
  $('btn-recover').onclick = recoverToRoad;
  let chaseYaw = null;
  let showroomOrbit = 0; // 展厅慢速自转角（拖拽经 look.yaw 叠加）
  function updateCamera(dt, shake) {
    const wasInCockpit = camera.near !== EXTERIOR_NEAR;
    camera.near = EXTERIOR_NEAR;
    // v2.14 展厅模式：车库内环绕展台车模（拖拽 look.yaw/pitch 叠加，松手不回正）
    if (isShowroom()) {
      cockpit?.hide();
      chaseYaw = null;
      rearBlend = 0;
      player.group.visible = true;
      showroomOrbit += dt * 0.25;
      const a = showroomOrbit + look.yaw;
      // 竖屏自适应：窄视野拉远相机防车模溢出裁切，同时压低目标高度让车居中偏上
      const aspect = innerWidth / Math.max(1, innerHeight);
      const portrait = aspect < 0.8;
      const r = Math.min(9.5, Math.max(6.2, (6.2 / aspect) * 0.85));
      const goal = camGoal.set(
        player.pos.x + Math.sin(a) * r,
        player.pos.y + (portrait ? 2.6 : 1.9) + look.pitch * 5.5,
        player.pos.z + Math.cos(a) * r
      );
      camera.position.lerp(goal, 1 - Math.exp(-dt * 6));
      camTarget.copy(player.pos).add({ x: 0, y: portrait ? 0.55 : 0.75, z: 0 });
      camera.lookAt(camTarget);
      camera.fov += ((portrait ? 56 : 50) - camera.fov) * (1 - Math.exp(-dt * 5));
      camera.updateProjectionMatrix();
      $('vignette').style.opacity = 0;
      return;
    }
    // 松手后视角缓慢回正
    if (!look.dragging) {
      look.yaw *= Math.exp(-dt * 2.2);
      look.pitch *= Math.exp(-dt * 2.2);
    }
    const sk = Math.min(1, Math.abs(player.speed) / 53);
    const portrait = camera.aspect < .95;
    const snap = wasInCockpit || chaseYaw === null || camera.position.distanceToSquared(player.pos) > 52 ** 2;
    chaseYaw = snap ? player.yaw : chaseYaw + damp(0, angleDelta(chaseYaw, player.yaw), dt, 8);
    const active = drivingView();
    const mode = game.state === 'menu' ? 0 : cameraMode;
    const hood = mode === 2;
    const rear = active && input.rearView;
    const reduceMotion = motionPreference.matches;
    rearBlend = damp(rearBlend, rear ? 1 : 0, dt, 14);
    const forward = active && !reduceMotion && !rear && rearBlend < .01 && mode !== 3 && !look.dragging;
    const rush = THREE.MathUtils.smoothstep(player.speed, 18, 58);
    shutter = forward ? rush * Math.max(0, 1 - Math.abs(look.yaw) * 2) : 0;
    const lean = THREE.MathUtils.clamp(player.yawRate * sk, -1, 1) * .036;
    bank = reduceMotion ? 0 : (forward && !hood && !snap ? damp(bank, lean, dt, 5.5) : damp(bank, 0, dt, 10));
    if (mode === 3 && !rear) {
      cockpit ??= createCockpit();
      const headRoll = cockpit.frame(scene, player, camGoal, camTarget, look.yaw, look.pitch, reduceMotion);
      player.group.visible = false;
      camera.near = .26;
      camera.position.copy(camGoal);
      camera.lookAt(camTarget);
      if (!reduceMotion && headRoll) camera.rotateZ(headRoll);
      const cockpitFov = (portrait ? 77 : 69) + (reduceMotion ? 0 : sk * 4);
      camera.fov = reduceMotion ? cockpitFov : damp(camera.fov, cockpitFov, dt, 9);
    } else {
      cockpit?.hide();
      // A rear glance cuts outside instead of turning through the opaque cabin/exterior.
      if (mode === 3) {
        FWD.set(Math.sin(player.yaw), 0, Math.cos(player.yaw));
        camGoal.copy(player.pos).addScaledVector(FWD, 6.4);
        camGoal.y = Math.max(player.pos.y + 3.05, game.heightAt(camGoal) + .45);
        camTarget.copy(player.pos).addScaledVector(FWD, -8);
        camTarget.y += 1.4;
        player.group.visible = true;
        camera.position.copy(camGoal);
        camera.lookAt(camTarget);
        camera.fov = damp(camera.fov, 68 + (reduceMotion ? 0 : sk * 10) + (portrait ? 3 : 0), dt, 5);
      } else {
        updateExteriorCamera(dt, shake, mode, hood, snap, sk, portrait, reduceMotion);
      }
    }
    camera.updateProjectionMatrix();
    // 阴影相机跟随玩家
    sun.position.copy(player.pos).addScaledVector(weather.direction, SUN_OFFSET.length());
    sun.target.position.copy(player.pos);
    // 速度晕影
    $('vignette').style.opacity = reduceMotion ? 0 : (sk * sk * 0.55).toFixed(2);
  }

  function updateExteriorCamera(dt, shake, mode, hood, snap, sk, portrait, reduceMotion) {
    const tailYaw = (hood ? player.yaw : chaseYaw) + look.yaw;
    const targetLead = reduceMotion || hood
      ? 0
      : Math.max(-.17, Math.min(.17, player.yawRate * .14)) * Math.min(1, Math.max(0, player.speed / 10));
    camLead = snap || reduceMotion ? targetLead : damp(camLead, targetLead, dt, 7.5);
    const targetPitchCue = reduceMotion || hood ? 0 : THREE.MathUtils.clamp(player.bodyPitch || 0, -.04, .055);
    camPitchCue = snap || reduceMotion ? targetPitchCue : damp(camPitchCue, targetPitchCue, dt, 8);
    const aimYaw = tailYaw + (hood ? 0 : camLead);
    FWD.set(Math.sin(tailYaw), 0, Math.cos(tailYaw));
    aim.set(Math.sin(aimYaw), 0, Math.cos(aimYaw));
    const distance = mode === 0 ? -(8.9 + sk * 2.6 + (portrait ? 1.65 : 0)) : -(6.2 + sk * 1.8);
    camGoal.copy(player.pos).addScaledVector(FWD, hood ? 2.55 : distance);
    camGoal.y += hood ? 1.12 : Math.max(1.15, (mode === 1 ? 2.9 : 3.65) + sk * .65 + (portrait ? .35 : 0) + look.pitch * 9 - camPitchCue * 2.2);
    camTarget.copy(player.pos).addScaledVector(aim, hood ? 14 : 5.8 + sk * 9.2);
    camTarget.y += (hood ? 1.12 : 1.48) + look.pitch * (hood ? 10 : 2) - (hood ? 0 : camPitchCue * 1.4);
    if (rearBlend > .001) {
      // Move outside the body on an arc. From the hood, the position stays in front and only the view turns.
      const rearYaw = tailYaw + angleDelta(tailYaw, player.yaw) * rearBlend;
      const orbitYaw = rearYaw + (hood ? 0 : Math.PI * (1 - rearBlend));
      const r = THREE.MathUtils.lerp(hood ? 2.55 : -distance, 6.4, rearBlend);
      camGoal.x = player.pos.x + Math.sin(orbitYaw) * r;
      camGoal.z = player.pos.z + Math.cos(orbitYaw) * r;
      camGoal.y = THREE.MathUtils.lerp(camGoal.y, player.pos.y + 3.05, rearBlend);
      const viewYaw = hood ? rearYaw + Math.PI * rearBlend : orbitYaw - Math.PI + camLead * (1 - rearBlend);
      const reach = THREE.MathUtils.lerp(hood ? 11.45 : -distance + 5.8 + sk * 9.2, r + 8, rearBlend);
      camTarget.x = camGoal.x + Math.sin(viewYaw) * reach;
      camTarget.z = camGoal.z + Math.cos(viewYaw) * reach;
      camTarget.y = THREE.MathUtils.lerp(camTarget.y, player.pos.y + 1.4, rearBlend);
    }
    player.group.visible = !hood || rearBlend > .7;
    if (!hood || rearBlend > .25) camGoal.y = Math.max(camGoal.y, game.heightAt(camGoal) + .45);
    camera.position.lerp(camGoal, snap || hood ? 1 : 1 - Math.exp(-dt * (rearBlend > .001 ? 26 : 8)));
    const impact = reduceMotion ? 0 : Math.max(0, shake - .15) * .52;
    if (impact > 0) {
      camera.position.x += (Math.random() - .5) * impact * .32;
      camera.position.y += (Math.random() - .5) * impact * .21;
    }
    camera.lookAt(camTarget);
    camera.rotateZ(bank);
    const baseFov = mode === 2 ? 68 : mode === 1 ? 62 : 59;
    const speedFov = reduceMotion ? 0 : sk * 9.5 + shutter * 2.4;
    const targetFov = baseFov + speedFov + (portrait ? 3 : 0);
    camera.fov = reduceMotion ? targetFov : damp(camera.fov, targetFov, dt, 5);
  }

  function orbit(yaw) {
    look.yaw = yaw;
    look.pitch = 0;
  }

  function preparePhoto() {
    cockpit?.hide();
    camera.near = EXTERIOR_NEAR;
    player.group.visible = true;
  }

  return { update: updateCamera, cycleCamera, recoverToRoad, drivingView, motionPreference,
    frameShowroom, orbit, preparePhoto, get shutter() { return shutter; } };
}
