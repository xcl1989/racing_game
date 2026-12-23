// input.js — 键盘、触屏、陀螺仪与 Gamepad 统一输入
// 对外暴露 input 对象：throttle(0..1) brake(0/1) steer(-1..1) handbrake(bool)

import { cruiseThrottle } from './steering.js';

export const input = {
  throttle: 0,
  brake: 0,
  steer: 0,
  handbrake: false,
  rearView: false,
};

const keys = {};
let padId = null, padStart = false;
const announcedPads = new Set();
let actions = {};
const drag = { pointer: null, start: 0, steer: 0 };

function mergeGamepad() {
  let pad;
  try {
    const pads = navigator.getGamepads?.();
    if (pads) for (const candidate of pads) if (candidate?.connected) { pad = candidate; break; }
  } catch { /* Gamepad may be blocked by Permissions Policy. */ }
  if (!pad) { padId = null; padStart = false; return; }
  const id = `${pad.index}:${pad.id}`;
  if (id !== padId) { padId = id; padStart = false; }
  const ax = pad.axes[0] ?? 0;
  const steer = Math.abs(ax) > .12 ? Math.sign(ax) * (Math.abs(ax) - .12) / .88 : 0;
  const gas = pad.buttons[7]?.value ?? 0;
  const brake = (pad.buttons[6]?.value ?? 0) > .5;
  const handbrake = !!pad.buttons[0]?.pressed;
  const start = !!pad.buttons[9]?.pressed;
  if (Math.abs(steer) > Math.abs(input.steer)) input.steer = steer;
  input.throttle = Math.max(input.throttle, gas);
  input.brake = Math.max(input.brake, Number(brake));
  input.handbrake ||= handbrake;
  if (start && !padStart) actions.pause?.();
  padStart = start;
  if ((steer || gas || brake || handbrake || start) && !announcedPads.has(id)) {
    announcedPads.add(id);
    actions.gamepad?.(pad.id);
  }
}

function refresh(withGamepad = false) {
  input.throttle = (keys['w'] || keys['arrowup']) ? 1 : 0;
  input.brake = (keys['s'] || keys['arrowdown']) ? 1 : 0;
  // Direction buttons override gyro while held; keyboard and gyro still work on their own.
  input.steer = 0;
  if (keys['a'] || keys['arrowleft'] || touch.left) input.steer -= 1;
  if (keys['d'] || keys['arrowright'] || touch.right) input.steer += 1;
  if (touch.gas) input.throttle = 1;
  if (touch.brake) input.brake = 1;
  if (drag.pointer !== null) input.steer = drag.steer;
  else if (gyro.enabled && !touch.left && !touch.right && !keys['a'] && !keys['d'] &&
      !keys['arrowleft'] && !keys['arrowright']) input.steer = gyro.steer;
  input.handbrake = !!keys[' '];
  input.rearView = !!keys.b || touch.rearView;
  if (withGamepad) mergeGamepad();
  if (touch.auto) updateCruise();
}

// ★ 主循环每帧轮询：AUTO/陀螺仪这类“非事件状态”必须每帧重算，
//   否则要等下一次按键事件才生效
let resetSteerPad = () => {};
export function clearTouchSteering() { if (drag.pointer !== null) resetSteerPad(); }
export function pollInput() { refresh(!document.hidden && document.hasFocus()); }

const touch = { gas: false, brake: false, left: false, right: false, auto: false, rearView: false };

// ---- 定速巡航（AUTO，v2.17 重做）----
// 语义：AUTO = 保持当前速度，绝不默认加速。
//  · 开启瞬间若车静止 → 不给油，原地待命（等人工给过一次油再锁速）
//  · 巡航中点油门/刹车 = 人工接管（暂停巡航）；松开瞬间锁定当下速度为新目标
//  · 锁定后用 PI 控制补油；转向期间让出动力，松舵后继续追踪原巡航速度。
// 车速来源：window.game.player.speed（main.js 尾部调试钩子，m/s）
const cruise = { target: null, integral: 0, relock: false };
const CRUISE = { KP: 0.45, KI: 0.55, MAX_I: 2, MIN_LATCH: 0.5 }; // MIN_LATCH m/s 以下不锁速（静止/倒车不自动给油）

function playerSpeed() {
  const p = window.game && window.game.player;
  return p && typeof p.speed === 'number' ? p.speed : null;
}

function cruiseReset() { cruise.target = null; cruise.integral = 0; cruise.relock = false; }

// 帧间隔：refresh() 既被 pollInput 每帧调用，也被按键事件临时调用，用真实时钟差算 dt
let lastPoll = 0;
function pollDt() {
  const now = performance.now();
  if (!lastPoll) { lastPoll = now; return 0; }
  const dt = Math.min(0.1, (now - lastPoll) / 1000);
  lastPoll = now;
  return dt;
}

function updateCruise() {
  // 油门/刹车/手刹任一人工输入都算接管（否则拉手刹减速后巡航会把车再加速拉回目标）
  const manual = input.throttle || input.brake || input.handbrake;
  if (manual) { cruise.relock = true; return; } // 人工接管：保持人工油门/刹车值
  const spd = playerSpeed();
  if (spd == null) return;                      // 还没进游戏（window.game 未就绪）
  if (cruise.relock) {                          // 接管刚结束 → 锁定当下速度
    cruise.relock = false;
    cruise.target = spd > CRUISE.MIN_LATCH ? spd : null;
    cruise.integral = 0;
  }
  if (cruise.target == null) return;            // 无锁速目标（静止开启）→ 不给油
  input.throttle = cruiseThrottle(cruise, spd, input.steer, pollDt(), CRUISE);
}

// ---- 陀螺仪转向 ----
// 手机横屏用 beta、竖屏用 gamma；开启瞬间记录回正位，带 5° 死区
const gyro = {
  enabled: false,
  supported: 'DeviceOrientationEvent' in window,
  steer: 0,
  offset: null,
};
export const gyroState = gyro;

function onOrient(e) {
  const type = (screen.orientation && screen.orientation.type) || '';
  let tilt;
  if (type.indexOf('landscape') === 0) {
    if (e.beta == null) return;
    tilt = e.beta * (type === 'landscape-primary' ? 1 : -1);
  } else {
    tilt = e.gamma;
  }
  if (!Number.isFinite(tilt)) return;
  if (gyro.offset == null) gyro.offset = tilt;
  const d = tilt - gyro.offset;
  const dz = 4;                              // 死区 4°，握稳不乱晃
  const norm = Math.abs(d) < dz
    ? 0
    : Math.max(-1, Math.min(1, (d - Math.sign(d) * dz) / 32)); // 死区外 32° 到满舵
  // P44: gentle center-precision curve + light low-pass suppresses wrist micro-tremor on mobile gyro.
  const curved = Math.sign(norm) * (0.65 * Math.abs(norm) + 0.35 * norm * norm);
  gyro.steer = curved === 0 ? 0 : gyro.steer + (curved - gyro.steer) * 0.55;
}

// 开/关陀螺仪；iOS 13+ 需要用户手势触发权限申请
export function toggleGyro() {
  if (!gyro.supported) {
    return Promise.resolve({ ok: false, on: false, msg: '此设备不支持陀螺仪' });
  }
  if (!window.isSecureContext) {
    return Promise.resolve({
      ok: false, on: false,
      msg: location.hostname
        ? `陀螺仪需要 HTTPS：请用 https://${location.hostname}:8443 打开并接受证书警告`
        : '陀螺仪需要 HTTPS：请用 HTTPS 地址打开并接受证书警告',
    });
  }
  if (gyro.enabled) {
    gyro.enabled = false;
    gyro.steer = 0;
    window.removeEventListener('deviceorientation', onOrient);
    return Promise.resolve({ ok: true, on: false });
  }
  const DOE = window.DeviceOrientationEvent;
  let req;
  try { req = DOE.requestPermission ? DOE.requestPermission() : 'granted'; }
  catch { return Promise.resolve({ ok: false, on: false, msg: '陀螺仪权限申请失败' }); }
  return Promise.resolve(req).then((state) => {
    if (state !== 'granted') return { ok: false, on: false, msg: '陀螺仪权限被拒绝' };
    gyro.enabled = true;
    gyro.offset = null; // 开启后第一帧姿态 = 回正位
    gyro.steer = 0;
    window.addEventListener('deviceorientation', onOrient);
    return { ok: true, on: true };
  }).catch(() => ({ ok: false, on: false, msg: '陀螺仪权限申请失败' }));
}

function bindBtn(id, prop) {
  const el = document.getElementById(id);
  if (!el) return;
  let pointer = null;
  const release = () => { pointer = null; touch[prop] = false; el.classList.remove('active'); refresh(); };
  const down = e => {
    if (e.button !== 0 || pointer !== null) return;
    e.preventDefault(); pointer = e.pointerId;
    if (el.hasPointerCapture(e.pointerId) || e.isTrusted) el.setPointerCapture(e.pointerId);
    touch[prop] = true; el.classList.add('active'); refresh();
  };
  const up = e => { if (e.pointerId === pointer) release(); };
  el.addEventListener('pointerdown', down);
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture', 'pointerleave']) el.addEventListener(type, up);
  window.addEventListener('blur', release);

}

function bindSteerPad() {
  const pad = document.getElementById('steer-pad');
  const controls = document.getElementById('controls');
  const toggles = ['btn-touch-steer', 'btn-pause-touch-steer'].map(id => document.getElementById(id));
  let enabled = false;
  try { enabled = localStorage.getItem('rg_touch_analog') === '1'; } catch { /* optional preference */ }
  const finish = () => {
    const pointer = drag.pointer;
    drag.pointer = null;
    drag.steer = 0;
    if (pointer !== null && pad.hasPointerCapture(pointer)) pad.releasePointerCapture(pointer);
    pad.classList.remove('active');
    pad.style.removeProperty('--steer-offset');
    refresh();
  };
  resetSteerPad = finish;
  const sync = () => {
    pad.hidden = !enabled;
    controls.classList.toggle('analog', enabled);
    for (const button of toggles) {
      button.textContent = `触屏转向: ${enabled ? '拖动微调' : '按键'}`;
      button.setAttribute('aria-pressed', String(enabled));
    }
  };
  for (const button of toggles) button.addEventListener('click', () => {
    finish();
    enabled = !enabled;
    try { localStorage.setItem('rg_touch_analog', enabled ? '1' : '0'); } catch { /* session only */ }
    sync();
  });
  pad.addEventListener('pointerdown', e => {
    if (!enabled || e.button !== 0 || drag.pointer !== null) return;
    e.preventDefault();
    drag.pointer = e.pointerId;
    drag.start = e.clientX;
    if (e.isTrusted) pad.setPointerCapture(e.pointerId);
    pad.classList.add('active');
    refresh();
  });
  pad.addEventListener('pointermove', e => {
    if (e.pointerId !== drag.pointer) return;
    const delta = e.clientX - drag.start;
    drag.steer = Math.sign(delta) * Math.min(1, Math.max(0, (Math.abs(delta) - 3) / 39));
    pad.style.setProperty('--steer-offset', `${drag.steer * 36}px`);
    refresh();
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    pad.addEventListener(type, e => { if (e.pointerId === drag.pointer) finish(); });
  }
  for (const type of ['blur', 'orientationchange']) window.addEventListener(type, finish);
  document.addEventListener('visibilitychange', () => { if (document.hidden) finish(); });
  sync();
}

export function initInput(callbacks) {
  actions = callbacks;
  bindSteerPad();
  window.addEventListener('keydown', (e) => {
    const k = e.key.toLowerCase();
    if (k === ' ' && e.target instanceof HTMLButtonElement) return;
    keys[k] = true;
    if (!e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (k === 'escape') actions.pause?.();
      if (k === 'c') actions.camera?.();
      if (k === 'r') actions.recover?.();
    }
    if ([' ', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) e.preventDefault();
    refresh();
  });
  window.addEventListener('keyup', (e) => { keys[e.key.toLowerCase()] = false; refresh(); });

  bindBtn('btn-rear-view', 'rearView');
  bindBtn('btn-gas', 'gas');
  bindBtn('btn-brake', 'brake');
  bindBtn('btn-steer-left', 'left');
  bindBtn('btn-steer-right', 'right');
  window.addEventListener('blur', () => {
    for (const key of Object.keys(keys)) delete keys[key];
    refresh();
  });
  window.addEventListener('orientationchange', () => { gyro.offset = null; gyro.steer = 0; });

  // AUTO 定速巡航开关（点按切换）；托管时油门键变暗降噪
  const autoEl = document.getElementById('btn-auto');
  if (autoEl) {
    const gasEl = document.getElementById('btn-gas');
    autoEl.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      touch.auto = !touch.auto;
      cruiseReset(); // 开/关都清空锁速状态：重开时若在行驶中会自动重锁当下速度
      autoEl.classList.toggle('active', touch.auto);
      if (gasEl) gasEl.classList.toggle('dimmed', touch.auto);
      refresh();
    });
    // 手机默认开启定速巡航（静止时待命，不给油）
    if (/Mobi|Android|iPhone|iPad/i.test(navigator.userAgent)) {
      touch.auto = true;
      autoEl.classList.add('active');
      if (gasEl) gasEl.classList.add('dimmed');
      refresh(); // 立即生效，不等第一次触摸
    }
  }

  // 手机默认自动开启陀螺仪（iOS 无手势授权会静默失败，
  // 此时保留菜单按钮由用户手动开启）
  if (/Mobi|Android|iPhone|iPad/i.test(navigator.userAgent)) {
    toggleGyro().then((r) => {
      if (r.on) {
        const gEl = document.getElementById('btn-gyro');
        if (gEl) gEl.textContent = '陀螺仪: 开';
        actions.gyro?.();
      } else if (gyro.supported && window.isSecureContext) {
        // iOS 授权失败：菜单按钮闪烁提示手动开启
        const gEl = document.getElementById('btn-gyro');
        if (gEl) gEl.classList.add('attention');
      }
    });
  }

  // 阻止手机上页面滚动/双击缩放
  document.body.addEventListener('touchmove', (e) => e.preventDefault(), { passive: false });
}
