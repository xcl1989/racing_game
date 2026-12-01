// weather.js — 动态天气系统：晴 / 多云 / 阴 / 雨 / 雾 / 雪
// 联动五件事：
//   1. 天穹重绘（painter.repaint）+ PMREM 环境重烘（光照与背景保持同源）
//   2. 太阳平行光 / 半球光强度与色温
//   3. 雾颜色与浓度（fogNear/fogFar）
//   4. 渲染曝光 toneMappingExposure + 云层透明度/染色 + 太阳 sprite 淡出
//   5. 雨粒子强度 + 雨声 + 路面湿滑系数（wet，main.js 转交给 player）
// 过渡用 smoothstep 缓动，重绘/重烘按 0.5s 节流（只在过渡期间发生）
import * as THREE from 'three';
import { SUN_DIRECTION } from './environment.js';
import { setWaterSun } from './water.js';

const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (t) => t * t * (3 - 2 * t);
const C = (hex) => new THREE.Color(hex);

// 天气参数表（sky 为天穹渐变 stop，其余为灯光/雾/后期）
export const WEATHER_TYPES = {
  sunny: {
    label: '晴',
    sky: { zenith: '#245387', mid: '#578fbc', horizon: '#d4e3e8', g1: '#9db3a4', g2: '#54685a', g3: '#3a4a40', sunGlow: 0.7 },
    // v2.13 Forza 级晴天观感：黄金时刻更亮更饱（太阳/曝光/半球同步抬）
    // v2.22：太阳再暖再强一档 + 环境对比加深（阴影更有戏，直射面更金）
    sunI: 1.95, sunColor: 0xffe7c7, hemiI: 0.48, hemiSky: 0xbfd9ff, hemiGnd: 0x556a40,
    fogColor: 0xc2d4df, fogNear: 320, fogFar: 2700, exp: 1.04,
    cloudMul: 1.0, cloudTint: 0xffffff, sunSprite: 1.0,
    rain: 0, wet: 0, snow: 0,
  },
  cloudy: {
    label: '多云',
    sky: { zenith: '#3f6389', mid: '#7094ae', horizon: '#c8d5dd', g1: '#8fa094', g2: '#4e5e52', g3: '#38443e', sunGlow: 0.3 },
    sunI: 1.25, sunColor: 0xfff0d8, hemiI: 0.68, hemiSky: 0xc4d4e4, hemiGnd: 0x54604c,
    fogColor: 0xb9c9d3, fogNear: 240, fogFar: 1850, exp: 0.94,
    cloudMul: 1.35, cloudTint: 0xf0f2f5, sunSprite: 0.35,
    rain: 0, wet: 0.15, snow: 0,
  },
  overcast: {
    label: '阴',
    sky: { zenith: '#465460', mid: '#74808b', horizon: '#adb9bf', g1: '#7a8078', g2: '#444c46', g3: '#333a36', sunGlow: 0.06 },
    sunI: 0.6, sunColor: 0xcdd5e0, hemiI: 0.8, hemiSky: 0xaeb8c2, hemiGnd: 0x4c524c,
    fogColor: 0x9eacb5, fogNear: 190, fogFar: 1250, exp: 0.84,
    cloudMul: 1.55, cloudTint: 0xc8ccd2, sunSprite: 0.06,
    rain: 0, wet: 0.35, snow: 0,
  },
  // Backlog §5: fog is a weather of its own, not a darker overcast — fogNear collapses to ~25 m.
  fog: {
    label: '雾',
    sky: { zenith: '#7d8994', mid: '#9aa5ad', horizon: '#c3cad0', g1: '#a7aaa6', g2: '#6f746f', g3: '#555a56', sunGlow: 0.04 },
    sunI: 0.5, sunColor: 0xd9dee4, hemiI: 0.9, hemiSky: 0xc6cdd3, hemiGnd: 0x6a6f6a,
    fogColor: 0xb7c0c7, fogNear: 24, fogFar: 190, exp: 0.9,
    cloudMul: 1.2, cloudTint: 0xd4d9de, sunSprite: 0.04,
    rain: 0, wet: 0.25, snow: 0,
  },
  // Backlog §5: snow is its own preset. `snow` drives ground cover, particles and grip,
  // while `wet` stays moderate so the water film does not double-count the grip loss.
  snow: {
    label: '雪',
    sky: { zenith: '#6f7c8c', mid: '#98a3b1', horizon: '#cfd6de', g1: '#b9bdbf', g2: '#7d8587', g3: '#5c6467', sunGlow: 0.05 },
    sunI: 0.55, sunColor: 0xdfe6ee, hemiI: 1.05, hemiSky: 0xd6dde6, hemiGnd: 0x8a9098,
    fogColor: 0xc9d1da, fogNear: 110, fogFar: 760, exp: 0.98,
    cloudMul: 1.5, cloudTint: 0xdfe4ea, sunSprite: 0.05,
    rain: 0, wet: 0.1, snow: 1,
  },
  rain: {
    label: '雨',
    sky: { zenith: '#303c49', mid: '#566575', horizon: '#9baab2', g1: '#666c66', g2: '#3c423e', g3: '#2e3431', sunGlow: 0 },
    sunI: 0.35, sunColor: 0xb8c2cc, hemiI: 0.85, hemiSky: 0x9aa6b2, hemiGnd: 0x424a44,
    fogColor: 0x899aa6, fogNear: 130, fogFar: 850, exp: 0.87,
    cloudMul: 1.45, cloudTint: 0xaab0b8, sunSprite: 0,
    rain: 1, wet: 1, snow: 0,
  },
};

// 参数加权抽取（避免连续同款）
const WEIGHTS = [['sunny', 0.38], ['cloudy', 0.21], ['overcast', 0.17], ['rain', 0.13], ['fog', 0.06], ['snow', 0.05]];

function pickNext(cur) {
  let r = Math.random();
  let name = 'sunny';
  for (const [k, w] of WEIGHTS) {
    if (k === cur) continue; // 简化：抽中当前型重抽（权和无视 cur，概率近似即可）
    r -= w;
    if (r <= 0) { name = k; break; }
  }
  return name === cur ? 'cloudy' : name;
}

// 数值化参数（颜色转 THREE.Color，供逐帧混合）
function toParams(t) {
  return {
    zenith: C(t.sky.zenith), mid: C(t.sky.mid), horizon: C(t.sky.horizon),
    g1: C(t.sky.g1), g2: C(t.sky.g2), g3: C(t.sky.g3), sunGlow: t.sky.sunGlow,
    sunI: t.sunI, sunColor: C(t.sunColor), hemiI: t.hemiI,
    hemiSky: C(t.hemiSky), hemiGnd: C(t.hemiGnd),
    fogColor: C(t.fogColor), fogNear: t.fogNear, fogFar: t.fogFar,
    exp: t.exp, cloudMul: t.cloudMul, cloudTint: C(t.cloudTint),
    sunSprite: t.sunSprite, rain: t.rain, wet: t.wet, snow: t.snow,
  };
}

function blendParams(a, b, t) {
  const out = {};
  for (const k of Object.keys(a)) {
    const va = a[k], vb = b[k];
    if (va instanceof THREE.Color) out[k] = va.clone().lerp(vb, t);
    else out[k] = lerp(va, vb, t);
  }
  return out;
}

export const LIGHTING_MODES = { day: '白昼', dusk: '黄昏', night: '夜景', cycle: '自动循环' };
// Build from elevation so normalize() cannot lift the sun: y=0.19 after normalization.
const duskElevation = Math.asin(0.19), duskAzimuth = Math.atan2(SUN_DIRECTION.z, SUN_DIRECTION.x);
const duskDirection = new THREE.Vector3(Math.cos(duskElevation) * Math.cos(duskAzimuth), 0.19, Math.cos(duskElevation) * Math.sin(duskAzimuth));
const moonDirection = new THREE.Vector3(-0.46, 0.59, -0.65).normalize();
const palettes = [null, {
  zenith: '#424178', mid: '#99708f', horizon: '#f7a978', g1: '#a27f78', g2: '#574d5a', g3: '#3e394a',
  sunI: 1.35, sunColor: 0xffb17b, hemiI: 0.63, hemiSky: 0xb6b5ef, hemiGnd: 0x685e73,
  fogColor: 0xc98277, exp: 0.97, cloudMul: 1.02, cloudTint: 0xe2a9a3, sunGlow: 0.66, sunSprite: 0.82,
}, {
  zenith: '#050a1c', mid: '#0c1733', horizon: '#1c2846', g1: '#1b2234', g2: '#121828', g3: '#0b0f1c',
  sunI: 0.26, sunColor: 0xb4ccff, hemiI: 0.5, hemiSky: 0x6f8cc9, hemiGnd: 0x3a4158,
  fogColor: 0x121a2c, exp: 0.72, cloudMul: 0.18, cloudTint: 0x4a5a7a, sunGlow: 0.06, sunSprite: 0.42,
}].map((p) => p && Object.fromEntries(Object.entries(p).map(([key, value]) =>
  [key, typeof value === 'string' || ['sunColor', 'hemiSky', 'hemiGnd', 'fogColor', 'cloudTint'].includes(key) ? C(value) : value])));
const wrap = (v) => ((v % 1) + 1) % 1;
function solarPhase(t) {
  if (t < 0.28) return 0;
  if (t < 0.48) return smooth((t - 0.28) / 0.20);
  if (t < 0.68) return 1 + smooth((t - 0.48) / 0.20);
  if (t < 0.83) return 2;
  return 2 * (1 - smooth((t - 0.83) / 0.17));
}
function shaded(weather, phase) {
  if (phase <= 0) return weather;
  const wet = weather.wet;
  const target = (index) => index === 0 ? weather : {
    ...weather, ...palettes[index],
    sunI: palettes[index].sunI * (1 - wet * (index === 2 ? 0.42 : 0.72)),
    sunSprite: palettes[index].sunSprite * (1 - wet * 0.82),
    sunGlow: palettes[index].sunGlow * (1 - wet * 0.82),
    fogNear: Math.min(weather.fogNear, index === 1 ? 260 : 220),
    fogFar: Math.min(weather.fogFar, index === 1 ? 2200 : 1550),
    cloudMul: palettes[index].cloudMul * weather.cloudMul,
    horizon: palettes[index].horizon.clone().lerp(weather.horizon, wet * 0.18),
  };
  const a = Math.min(1, Math.floor(phase));
  return blendParams(target(a), target(a + 1), phase - a);
}

const hex = (c) => `#${c.getHexString()}`;

export function createWeather({
  scene, painter, bakeEnvironment, hemi, sun, sunSprite, clouds,
  rain, snow = null, audio, onNotice,
}) {
  const snowSystem = snow;
  let cur = 'sunny';
  let next = null;
  let mix = 1;
  let timer = 75 + Math.random() * 45;  // 首次变天前的晴朗时长
  let repaintCd = 0;
  let announced = true, phase = 0, clock = 0, probePhase = 0, bakes = 0;
  let mode = 'day';
  const direction = SUN_DIRECTION.clone();
  // Interpolate elevation and azimuth separately so the sun's height reaches the
  // palette's value exactly; vector lerp + normalize() held dusk at ~0.32.
  const elevation = (v) => Math.asin(Math.max(-1, Math.min(1, v.y)));
  const azimuth = (v) => Math.atan2(v.z, v.x);
  const setDirection = (a, b, t) => {
    let dAz = azimuth(b) - azimuth(a);
    if (dAz > Math.PI) dAz -= Math.PI * 2;
    if (dAz < -Math.PI) dAz += Math.PI * 2;
    const el = elevation(a) + (elevation(b) - elevation(a)) * t;
    const az = azimuth(a) + dAz * t;
    direction.set(Math.cos(el) * Math.cos(az), Math.sin(el), Math.cos(el) * Math.sin(az)).normalize();
  };


  // 混合起点定格在过渡开始时的 cur（不能把混合结果写回起点，否则指数漂移）
  const presets = Object.fromEntries(Object.entries(WEATHER_TYPES).map(([key, preset]) => [key, toParams(preset)]));
  let currentP = presets.sunny;
  let startP = currentP;

  function refreshSky(p) {
    painter.repaint({
      zenith: hex(p.zenith), mid: hex(p.mid), horizon: hex(p.horizon),
      g1: hex(p.g1), g2: hex(p.g2), g3: hex(p.g3),
      sunX: Math.atan2(direction.z, direction.x) / (2 * Math.PI) + 0.5,
      sunY: 0.5 - Math.asin(direction.y) / Math.PI, sunGlow: p.sunGlow * 0.36,
      stars: Math.max(0, phase - 1) * (1 - p.wet * 0.9),
    });
    scene.environment = bakeEnvironment(p, direction);
    probePhase = phase; bakes++;
  }
  refreshSky(startP);
  const fog = scene.fog;

  const weather = {
    exposure: startP.exp,
    wet: 0,                             // 路面湿滑 0..1（main.js 每帧转交给 player）
    snow: 0,                            // 积雪 0..1（雪天 1，过渡期与 wet 独立平滑）
    get type() { return cur; },
    get mode() { return mode; },
    get night() { return Math.max(0, phase - 1); },
    get direction() { return direction; },
    setLighting(name) {
      if (!Object.hasOwn(LIGHTING_MODES, name) || name === mode) return false;
      if (name === 'cycle') clock = phase >= 1.8 ? 0.72 : phase >= 0.7 ? 0.48 : 0.20;
      mode = name;
      return true;
    },
    get label() { return WEATHER_TYPES[cur].label; },

    // 内部状态（测试/调试用）
    debug() { return { cur, next, mix, timer, announced, phase, clock, bakes }; },

    // 强制切到某天气（测试/调试钩子）
    force(name) {
      if (!WEATHER_TYPES[name] || (name === cur && mix >= 1)) return false;
      next = name;
      startP = currentP; // 从当前画面接续，过渡中强制变天也不跳回旧预设
      mix = 0;
      announced = false;
      return true;
    },

    update(dt, camPos) {
      // 触发下一次变天
      timer -= dt;
      if (mix >= 1 && timer <= 0) {
        next = pickNext(cur);
        startP = currentP; // 从当前画面接续，过渡中强制变天也不跳回旧预设
        mix = 0;
        announced = false;
      }
      const transitioning = mix < 1;
      // 过渡推进（14s 缓动）
      if (mix < 1) {
        mix = Math.min(1, mix + dt / 14);
        if (mix >= 1 && !announced) {
          cur = next;
          timer = 80 + Math.random() * 70;
          announced = true;
          if (onNotice) onNotice(WEATHER_TYPES[cur].label);
        }
      }

      const targetP = presets[mix >= 1 ? cur : next];
      currentP = mix >= 1 ? targetP : blendParams(startP, targetP, smooth(mix));
      if (mode === 'cycle') clock = wrap(clock + dt / 1200);
      const targetPhase = mode === 'cycle' ? solarPhase(clock) : ['day', 'dusk', 'night'].indexOf(mode);
      // ~14 s per lighting phase (matches the weather crossfade); the cycle itself is 20 min.
      phase += THREE.MathUtils.clamp(targetPhase - phase, -dt * 0.07, dt * 0.07);
      // Spherical interpolation keeps the sun's elevation honest; a vector lerp followed by
      // normalize() would hold the dusk sun at ~0.32 instead of the intended 0.19.
      if (phase <= 1) setDirection(SUN_DIRECTION, duskDirection, phase);
      else setDirection(duskDirection, moonDirection, phase - 1);
      const p = shaded(currentP, phase);
      weather.wet = currentP.wet;
      // Snow cover trails the sky crossfade: it keeps accumulating for a while after the sky turns,
      // and lingers after the snow stops. Ends exactly on the preset value so tests can assert it.
      const snowTarget = currentP.snow;
      if (snowTarget > weather.snow) weather.snow = Math.min(snowTarget, weather.snow + dt / 22);
      else weather.snow = Math.max(snowTarget, weather.snow - dt / 40);

      // ---- 灯光 / 雾 / 曝光 / 云 / 太阳 sprite ----
      sun.intensity = p.sunI;
      sun.color.copy(p.sunColor);
      setWaterSun(p.sunColor, p.sunGlow / .7);
      hemi.intensity = p.hemiI;
      hemi.color.copy(p.hemiSky);
      hemi.groundColor.copy(p.hemiGnd);
      fog.color.copy(p.fogColor);
      fog.near = p.fogNear;
      fog.far = p.fogFar;
      weather.exposure = p.exp;
      sunSprite.material.opacity = 0.85 * p.sunSprite;
      sunSprite.material.color.copy(p.sunColor);
      sunSprite.scale.setScalar(75 - 36 * weather.night);
      for (const c of clouds) {
        c.material.opacity = Math.min(1, c.userData.baseO * p.cloudMul);
        c.material.color.copy(p.cloudTint);
      }

      // ---- 天穹重绘 + 环境重烘（0.5s 节流，仅过渡期间发生）----
      repaintCd -= dt;
      const lightingChanged = Math.abs(phase - probePhase) >= 0.06 || (phase === targetPhase && Math.abs(phase - probePhase) > 0.001);
      if ((transitioning || lightingChanged) && (repaintCd <= 0 || (transitioning && mix === 1))) {
        repaintCd = 0.5;
        refreshSky(p);
      }

      // ---- 雨 / 雪 ----
      rain.setIntensity(p.rain);
      rain.update(dt, camPos);
      if (audio) audio.setRain(p.rain);
      if (snowSystem) {
        snowSystem.setIntensity(weather.snow);
        snowSystem.update(dt, camPos);
      }
    },
  };
  return weather;
}
