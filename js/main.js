import { bootText, menuText, settingsLabels, weatherNotice, padNotice, freeMode, loadedSlot,
  dailyHeading, achievementsHeading, slotText, slotLabels, slotTitle, confirmBroken, confirmDelete, importErrors, importedSlot } from './strings.js';
// main.js — 启动装配：渲染器/场景/灯光 → 赛道/场景/车辆 → 主循环
import * as THREE from 'three';
import { dressBlocks, buildStreetFurniture, createPedestrians, streetPools } from './city-life.js';
import { officeNight } from './biomes.js';
import { dressWindows } from './p10-storefronts.js';
import { createShowroom } from './showroom.js';
import { buildTrack } from './track.js';
import { buildScenery } from './scenery.js';
import { PlayerCar, AICar, loadCarTemplate } from './car.js';
import { createModelQueue } from './model-queue.js';
import { DustSystem, WheelSpray, SmokeSystem, SkidMarks, RainSystem, createComposer, EngineAudio } from './fx.js';
import { initInput, input, gyroState, toggleGyro, pollInput } from './input.js';
import { Game } from './game.js';
import { buildWorld } from './world.js';
import { preparePassing, createTrafficSignals } from './traffic-maneuvers.js';
import { prepareTraffic } from './traffic.js';
import { createCityTrafficRouting } from './traffic-routing.js';
import { upgradeRealism } from './realism.js';
import { setRoadWet, setRoadSnow } from './roads.js';
import { installVisibility } from './visibility.js';
import { createOutdoorLight } from './outdoor-light.js';
import { createSky } from './sky.js';
import { createWeather, LIGHTING_MODES, WEATHER_TYPES } from './weather.js';
import { SnowSystem } from './snow.js';
import { createOutdoorEnvironment } from './environment.js';
import { createNightDriving } from './night-driving.js';
import { createVolumetrics } from './volumetrics.js';
import { CAR_SPECS } from './cars.js';
import { createPhoto } from './photo.js';
import { createAdaptiveQuality } from './adaptive-quality.js';
import { createDrivingCamera, EXTERIOR_NEAR } from './driving-camera.js';
import { createCarShop } from './car-shop.js';
import { createTrafficVisuals, TRAFFIC_POOLS, PROCEDURAL_MODELS } from './traffic-visuals.js';
import { buildLandmarks, findLandmarkSpot } from './landmarks.js';
import { buildTrickSpots, buildTrickMarkers } from './tricks.js';
import { SaveManager, MAX_BACKUP_BYTES } from './save.js'; // v2.32 存档管理（3 槽位 localStorage）

const $ = (id) => document.getElementById(id);

// ---- 加载进度条：分阶段推进（世界构建 + GLB 车模），完成后淡出 ----
const ldFill = $('ld-fill');
const ldTip = $('ld-tip');
let progress = 0;
function setProgress(pct, tip) {
  progress = Math.max(progress, pct);
  if (ldFill) ldFill.style.width = progress + '%';
  if (ldTip && tip) ldTip.textContent = tip;
}
setProgress(4, bootText.engine);

// ---- 渲染器 / 场景 / 相机 ----
const isMobile = /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent);
let quality = !isMobile; // 手机默认低特效
let adaptiveEnabled = true;
try { adaptiveEnabled = localStorage.getItem('rg_adaptive') !== 'off'; } catch { /* optional preference */ }
const adaptive = createAdaptiveQuality({
  manualHigh: quality,
  enabled: adaptiveEnabled,
  getDevicePixelRatio: () => window.devicePixelRatio || 1,
  onApply: () => { if (typeof applyAdaptiveRender === 'function') applyAdaptiveRender(); },
});

const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(adaptive.pixelRatio());
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.07; // v2.13 与 sunny 预设同步（黄金时刻提亮）
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const { fogColor, fogNear, fogFar } = WEATHER_TYPES.sunny;
scene.fog = new THREE.Fog(fogColor, fogNear, fogFar);

const camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, EXTERIOR_NEAR, 2500);
camera.position.set(0, 5, -12);

// The visible sky stays lightweight; a linear HDR probe drives PBR lighting.
const pmrem = new THREE.PMREMGenerator(renderer);
const bakeOutdoorEnvironment = createOutdoorEnvironment(pmrem);

// ---- 灯光 ----
const hemi = new THREE.HemisphereLight(0xbfd9ff, 0x556a40, 0.62); // v2.13 与 sunny 预设同步
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xffe2b0, 1.95);
sun.castShadow = true;
sun.shadow.mapSize.set(quality ? 4096 : 2048, quality ? 4096 : 2048); // v2.21 桌面 4K 阴影贴图
sun.shadow.camera.left = -70; sun.shadow.camera.right = 70;
sun.shadow.camera.top = 70; sun.shadow.camera.bottom = -70;
sun.shadow.camera.far = 380;
sun.shadow.bias = -0.00035;   // 阴影范围收紧 → 同分辨率下更锐利
sun.shadow.normalBias = 0.03; // 法线偏移：根除大面积平地上的块状阴影残斑
scene.add(sun, sun.target);

const updateSky = createSky(scene, isMobile);

// ---- 世界构建 ----
setProgress(18, bootText.track);
const track = buildTrack(scene);
setProgress(30, bootText.world);
const world = buildWorld(scene);
// P16.1 地标：南城出口牌坊 / 乡村驿站加油棚 / 山顶观景台（离路 6–18 m、不压建筑）
// 在路线的多个站点/两侧尝试，取第一个满足净空的位置
const spotNear = (route, ts, offsets) => {
  for (const t of ts) for (const side of [1, -1]) {
    const s = findLandmarkSpot(world, route, t, side, offsets);
    if (s) return s;
  }
  return null;
};
const landmarkSpots = [
  { id: 'south_gate', name: '南城出口', reward: 20, radius: 22,
    ...spotNear(world.southConn, [0.08, 0.12, 0.16, 0.2, 0.24, 0.3, 0.04], [9, 12, 15]) },
  { id: 'valley_depot', name: '乡村驿站', reward: 25, radius: 22,
    ...spotNear(world.country, [0.08, 0.17, 0.21, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8], [9, 12, 15]) },
  { id: 'summit_view', name: '山顶观景台', reward: 40, radius: 26,
    ...spotNear(world.summitRing, [0.9, 0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8], [10, 14, 18]) },
  { id: 'valley_relay', name: '落霞中继站', reward: 35, radius: 23,
    ...spotNear(world.relay, [.5, .48, .52], [11, 14]) },
].filter((s) => s && Number.isFinite(s.x));
const landmarks = buildLandmarks(scene, world, landmarkSpots);
// P16.2 路边微玩法：测速相机 ×4 / 漂移区 ×3 / 跳远点 ×1（自动触发，无需报名）
const trickSpots = buildTrickSpots(world);
buildTrickMarkers(scene, trickSpots);
setProgress(44, bootText.forest);
const scenery = buildScenery(scene, track, world, !isMobile);
setProgress(58, bootText.rails);
track.railGroup = scenery.railGroup; // 护栏组：比赛显示/漫游隐藏
track.railGroup.visible = false;
upgradeRealism(scene); // v2.15：地面/远山/雾 材质真实化（构建后遍历升级，不动生成代码）
// 玩家在世界路网（高速/乡道/城市街道）上不算越野
// v2.20 越野分级：提供路面材质（'dirt' 土路半越野 / 'pave' 铺装）
track.surfaceOf = (pos) => world.surfaceAt(pos);

// Only the most recently driven car blocks the menu.
const modelFiles = {
  ferrari: ['ferrari.glb'],
  tesla: ['tesla.glb', { skipBounds: ['Object_45', 'Object_47'] }],
  porsche: ['porsche.glb'], su7: ['sus7_max.glb'], g63: ['g63.glb'],
  concept: ['concept.glb'], m4: ['bmw_m4_opt.glb'], m2g87: ['sedan_main.glb'],
  jeep392: ['jeep_wrangler_392_opt.glb'], yu7: ['xiaomi_yu7_web.glb'], su7ultra: ['xiaomi_su7_ultra_web.glb'],
};
const models = createModelQueue((id, progress) => {
  const [file, opts] = modelFiles[id];
  return loadCarTemplate(`models/${file}`, progress, { flip: id === 'ferrari', ...opts });
}, (templates) => console.log('[racing] car models =', Object.fromEntries(
  CAR_SPECS.map(({ id }) => [id, templates.get(id) ? 'glb' : 'fallback']),
)));
const { getTemplate } = models;
const saveMgr = new SaveManager();
const specFor = (id) => CAR_SPECS.find((spec) => spec.id === id) || CAR_SPECS[0];
const bootSpec = specFor(saveMgr.lastSlot >= 0 ? saveMgr.read(saveMgr.lastSlot)?.car : null);
const bootBytes = { loaded: 0, total: 0 };
setProgress(64, bootText.cars);
await models.request(bootSpec.id, ({ loaded, total }) => {
  bootBytes.loaded = Math.max(bootBytes.loaded, loaded);
  bootBytes.total = Math.max(bootBytes.total, total);
  if (bootBytes.total) setProgress(64 + 22 * Math.min(1, bootBytes.loaded / bootBytes.total));
});
setProgress(88, bootText.warm);

const ferrariTemplate = getTemplate('ferrari');
const player = new PlayerCar(bootSpec, getTemplate(bootSpec.id));
scene.add(player.group);
// 路线 → 车型类别：乡道/野径/盘山/环顶/湖西 → rough（越野为主）；其余 → road（轿车混行）
// 路线对象没有 id 字段，按对象引用匹配（与下方 T() 调用一一对应）。
const ROUGH_ROUTE_REFS = new Set([
  world.country, world.trail, world.mountainRoad, world.summitRing, world.westLake, world.roundabout,
]);
const ROUTE_CLASS_OF = (route) => (
  route === world.cityRoute ? 'city'
  : ROUGH_ROUTE_REFS.has(route) ? 'rough'
  : 'road'
);
const ais = [
  new AICar(0xd9dade, -3.5, 32, ferrariTemplate),   // 银（v2.20 车速随极速谱系上调 ×~1.33）
  new AICar(0x24405e, 0.5, 35, ferrariTemplate),    // 深蓝
  new AICar(0x3f444c, 3.5, 38, ferrariTemplate),    // 石墨灰
];
ais.forEach((a) => { a.group.visible = false; scene.add(a.group); });

// P15 多车型车流 / 比赛 AI 外观：只决定「长什么样」，不碰位置/车速/路线/规则。
// 车型池按路线类型分组、按固定种子轮转（不消耗 Math.random，保证固定种子布局与 v2.40 一致）。
const trafficVisuals = createTrafficVisuals(getTemplate);
// 比赛 AI 按赛事选车（公路赛跑车组 / 越野赛越野组）在 P15 第二批接入，首批只做普通车流。

// ---- NPC 车流（v2.19 重做）：分散全图 + 加量 ----
// 每条路线多台车按"均匀分槽+随机抖动"相位分布（startT），不再全堆在路线起点；
// 移动端减量，但保留每类道路的代表车流。
const traffic = [];
{
  const rnd = (a, b) => a + Math.random() * (b - a);
  const palette = [
    0x3a4048, 0x8a929c, 0x5b6b7c, 0x746666, 0xd8b022, 0x4a6b52, 0x7a6a55,
    0x6a7d5a, 0x4d5665, 0x8a7f6a, 0x557f6f, 0x6b5d7a, 0x5d6b7a, 0x8a6a52,
    0x46586e, 0x9a8a6a,
  ];
  // T(路线, 台数, [最低,最高]车速, 车道偏移, 是否双向)
  const q = isMobile ? 0.45 : 1;
  const T = (route, count, sp, lane, twoWay = false, name = 'route') => {
    const n = Math.max(1, Math.round(count * q));
    for (let k = 0; k < n; k++) {
      const dir = twoWay ? (k % 2 === 0 ? 1 : -1) : 1;
      const car = new AICar(
        palette[traffic.length % palette.length],
        lane,
        rnd(sp[0], sp[1]),
        ferrariTemplate,
        route,
        dir,
        (k + Math.random() * 0.6) / n, // 相位：均匀分槽 + 60% 槽宽抖动
      );
      car.patient = k % 3 === 1;
      traffic.push(car);
      // 登记车型意图（rough: 乡道/野径/盘山 → SUV 为主；road: 城区/高速/国道 → 轿车混行）
      trafficVisuals.assign(car, ROUTE_CLASS_OF(route), name, traffic.length - 1);
    }
  };
  T(world.highway, 7, [26, 33], -7.5, true, 'highway'); // 高速双向
  T(world.cityRoute, 5, [11, 15], -2.2, true, 'city'); // 城市环线（会等红灯）
  T(world.country, 3, [12, 16], -2, false, 'country');                          // 乡道土路
  T(world.national, 4, [18, 22], -2.6, true, 'national'); // 国道双向
  T(world.approachTraffic.lake, 2, [13, 16], -2.2, true, 'lake'); // 湖滨双向巡航
  T(world.mountainRoad, 2, [9, 12], -2.2, false, 'mountain');                    // 盘山慢车
  T(world.westLake, 2, [13, 16], -2, false, 'westLake');                         // 湖西环路
  T(world.northInterchange.traffic, 1, [26, 29], 0, false, 'north');                        // 北大道通勤
  T(world.approachTraffic.east, 1, [17, 20], -2.7, false, 'east'); // 东环联络线
  T(world.approachTraffic.belt, 1, [17, 20], -2.7, false, 'belt'); // 西北联络线
  T(world.summitRing, 1, [8, 10], -2, false, 'summit');
  T(world.roundabout, 1, [7, 9], -2, false, 'roundabout');
  T(world.trail, 1, [7, 10], 0, false, 'trail');
  T(world.swLink, 1, [20, 24], -2.4, false, 'swLink');                           // 西南连接线
}
for (const route of new Set([...traffic.map(t => t.route), track])) prepareTraffic(route);
traffic.forEach((t) => { t.group.visible = false; scene.add(t.group); });

const dust = new DustSystem(scene);
const skids = new SkidMarks(scene);
const smoke = new SmokeSystem(scene, quality ? 46 : 24);
const spray = new WheelSpray(scene, quality ? 72 : 36);
const audio = new EngineAudio();
// 户外泛光保留给高亮信标；高画质额外启用 GTAO。
const composer = createComposer(renderer, scene, camera, true, quality, quality ? 0.18 : 0.10);

// ---- 游戏与输入 ----
const game = new Game({ track, player, ais, dust, skids, smoke, spray, audio, world, traffic, trafficVisuals, getTemplate, landmarks: landmarks.list, trickSpots });
// v2.32 存档管理：3 槽位 + 最近槽位指针；未挂档（slotId<0）时 save() 静默跳过
game.saveMgr = saveMgr;
preparePassing(world, game.navGraph);
// These cars predate the nav graph; apply the new endpoint clearance before showing them.
for (const car of traffic) {
  const { patrolStart, patrolEnd, length } = car.route;
  if (patrolStart || patrolEnd) {
    car.total = THREE.MathUtils.clamp(car.total, (patrolStart ?? 0)+5, (patrolEnd ?? length)-5);
    car.placeOn(car.route);
  }
}
const updateTrafficSignals = createTrafficSignals(scene, traffic, world);
const cityTrafficRouting = createCityTrafficRouting(world, game.navGraph);
traffic.forEach((car, i) => cityTrafficRouting.install(car,
  Math.imul(i + 1, 0x9e3779b1) ^ Math.floor(car.total * 1000)));
game.toMenu();

// ---- 天气系统：晴/多云/阴/雨动态切换（雨粒子 + 雨声 + 湿滑联动）----
const rain = new RainSystem(scene, isMobile ? 380 : 900);
const snow = new SnowSystem(scene, isMobile ? 420 : 1200);
const weather = createWeather({
  scene, updateSky, bakeEnvironment: bakeOutdoorEnvironment,
  hemi, sun,
  rain, snow, audio,
  onNotice: (n) => game.toast(weatherNotice(n), 2600),
});
game.weatherType = () => weather.type;
const nightDriving = createNightDriving(scene, (p) => game.heightAt(p), updateSky.field, isMobile);
let lightsEnabled = true;
try {
  weather.setLighting(localStorage.getItem('rg_lighting') ?? 'day');
  lightsEnabled = localStorage.getItem('rg_headlights') !== 'off';
} catch { /* Browser storage can be unavailable. */ }
const nightWindows = [];
// One entry point for the per-frame lighting sync so tests can drive it without the render loop.
const syncNight = () => {
  const night = weather.night;
  officeNight.value = night;
  pools.visible = night > .015;
  pools.material.opacity = night * (.16 + .06*weather.wet) * (1-.62*weather.snow);
  if (shopLights) shopLights.emissiveIntensity = .12 + night*.88;
  const outdoors = !shop.active && game.state !== 'menu';
  player.setNightTail(outdoors ? night : 0);
  const fogBoost = THREE.MathUtils.clamp((420 - (scene.fog?.far ?? 2500)) / 260, 0, 1);
  const airScatter = Math.min(1.4, weather.wet * 0.9 + weather.snow * 0.65 + fogBoost * 1.1);
  nightDriving.update(player, night, quality && !isMobile, outdoors && lightsEnabled, airScatter, camera.near !== EXTERIOR_NEAR);
  scenery.lampHeadMaterial.emissiveIntensity = 0.09 + night * 2.15;
  for (const m of nightWindows) m.emissiveIntensity = night * 0.30;
};
nightDriving.sync = syncNight;
// 加载完成：进度拉满 + 淡出遮罩（menu 已由 toMenu() 显示）
setProgress(100, bootText.ready);
{
  const ld = $('loading');
  setTimeout(() => {
    ld.classList.add('done');
    setTimeout(() => ld.remove(), 700);
  }, 350);
}
const view = createDrivingCamera({ renderer, camera, scene, game, input, sun, weather, isShowroom: () => shop.active });
initInput({
  pause: () => { if (!shop.active) game.togglePause(); },
  camera: view.cycleCamera,
  recover: view.recoverToRoad,
  gamepad: (id) => game.toast(padNotice(id), 2400),
  gyro: syncSettings,
});

const showroomScene = createShowroom(pmrem);

function applyAdaptiveRender() {
  const pr = adaptive.pixelRatio();
  if (Math.abs(renderer.getPixelRatio() - pr) > 1e-4) renderer.setPixelRatio(pr);
  if (Math.abs(composer._pixelRatio - pr) > 1e-4) composer.setPixelRatio(pr);
  syncRenderProfile();
}

function syncRenderProfile() {
  const showroom = shop.active;
  const highFx = adaptive.highEffects();
  composer.renderPass.scene = showroom ? showroomScene : scene;
  if (composer.gtao) composer.gtao.enabled = adaptive.allowGTAO() && !showroom;
  composer.bloom.enabled = !showroom;
  composer.bloom.strength = highFx ? 0.18 : 0.10;
  composer.lens.set(showroom ? -1 : view.shutter, weather.night, weather.wet, highFx ? 1 : 0);
  if (!showroom) {
    const glow = weather.night * (1 + .55 * weather.wet);
    composer.bloom.strength = highFx ? .18 + .115 * glow : .10 + .075 * glow;
  }
  renderer.toneMappingExposure = showroom ? 0.82 : weather.exposure;
}

const shop = createCarShop({ game, models, saveMgr, specFor, scene, showroomScene, view,
  syncRenderProfile, enterFree });

// 菜单上的特效/声音开关（v2.22 语义：档位切换 像素比 + GTAO + Bloom 强度，Bloom 两端常开）
function syncSettings() {
  const labels = settingsLabels({ quality, adaptive: adaptive.enabled, lighting: LIGHTING_MODES[weather.mode],
    headlights: lightsEnabled, sound: audio.enabled, gyro: gyroState.enabled });
  for (const [key, label] of Object.entries(labels)) {
    for (const prefix of ['btn-', 'btn-pause-']) $(prefix + key).textContent = label;
  }
  for (const id of ['btn-adaptive', 'btn-pause-adaptive']) {
    $(id).setAttribute('aria-pressed', String(adaptive.enabled));
  }
}
function toggleQuality() {
  quality = !quality;
  adaptive.setManualHigh(quality);
  syncSettings();
}
function toggleAdaptive() {
  adaptive.setEnabled(!adaptive.enabled);
  try { localStorage.setItem('rg_adaptive', adaptive.enabled ? 'on' : 'off'); } catch { /* optional preference */ }
  syncSettings();
}
function toggleSound() {
  audio.init();
  audio.toggle();
  syncSettings();
}
let gyroPending = false;
async function toggleGyroUI() {
  if (gyroPending) return;
  gyroPending = true;
  try {
    const r = await toggleGyro();
    syncSettings();
    if (!r.ok) game.toast(r.msg, 3500);
    else if (r.on) game.toast(menuText.gyroOn, 3000);
    else game.toast(menuText.gyroOff, 2000);
  } finally { gyroPending = false; }
}
function toggleLighting() {
  const modes = Object.keys(LIGHTING_MODES);
  const value = modes[(modes.indexOf(weather.mode) + 1) % modes.length];
  weather.setLighting(value);
  try { localStorage.setItem('rg_lighting', value); } catch { /* optional preference */ }
  syncSettings();
  syncNight();
}
function toggleHeadlights() {
  lightsEnabled = !lightsEnabled;
  try { localStorage.setItem('rg_headlights', lightsEnabled ? 'auto' : 'off'); } catch { /* optional preference */ }
  syncSettings();
  syncNight();
}
for (const [key, handler] of Object.entries({ quality: toggleQuality, adaptive: toggleAdaptive, sound: toggleSound, gyro: toggleGyroUI,
  lighting: toggleLighting, headlights: toggleHeadlights })) {
  for (const prefix of ['btn-', 'btn-pause-']) $(prefix + key).onclick = handler;
}
syncSettings();

// ---- v2.32 存档管理面板 / 继续游戏 / 车店入口 / 关页兜底存档 ----
function updateMenuButtons() {
  const last = saveMgr.lastSlot >= 0 ? saveMgr.read(saveMgr.lastSlot) : null;
  $('btn-continue').style.display = last ? 'block' : 'none';
  $('btn-garage').style.display = last ? 'block' : 'none';
  $('btn-progress').style.display = last ? 'block' : 'none';
  if (last) {
    const spec = CAR_SPECS.find((x) => x.id === last.car) || CAR_SPECS[0];
    $('cont-sub').textContent =
      `${last.name} · ${spec.cn} · 💎${last.credits} · ${(last.odoTotal / 1000).toFixed(1)}km`;
  }
}

// 进自由漫游（新档/读档/换车后），有存档位置则传回原地
function enterFree(spec, msg) {
  game.startMode('free');
  const pos = game._savedPos;
  if (pos) {
    player.reset(new THREE.Vector3(pos.x, game.heightAt(pos), pos.z), pos.yaw);
    if (!track.isOffroad(player.pos, -1).off) game.lastRoadPos.copy(player.pos);
  }
  $('mode-val').textContent = freeMode(spec.name);
  game.toast(msg, 3200);
  updateMenuButtons();
}

function startSlot(slotId) {
  const data = saveMgr.read(slotId);
  if (!data) return;
  saveMgr.lastSlot = slotId;
  try { localStorage.setItem('rg_save_last', String(slotId)); } catch { /* noop */ }
  const spec = specFor(data.car);
  player.applySpec(spec, spec.useGLB ? getTemplate(spec.id) : null);
  // A non-recent slot can use the fallback on entry until its template is cached.
  if (spec.useGLB && !models.isSettled(spec.id)) models.request(spec.id);
  game.attachSave(slotId, data, saveMgr);
  player.setPaint(game.paint[spec.id]);
  player.setDecal(game.decals[spec.id]);
  enterFree(spec, loadedSlot(data.name));
}

function openProgress(opener) {
  if (opener.id === 'btn-progress') {
    const data = saveMgr.read(saveMgr.lastSlot);
    if (!data) return;
    if (game.slotId !== saveMgr.lastSlot) game.attachSave(saveMgr.lastSlot, data, saveMgr);
  }
  if (game.slotId < 0) { game.toast(menuText.needSave); return; }
  if (game.updateProgression({}, undefined, true)) game.save();
  const status = game.progressionStatus(), box = $('progressContent');
  box.replaceChildren();
  const section = (heading, items) => {
    const title = document.createElement('h3'); title.textContent = heading; box.append(title);
    for (const item of items) {
      const row = document.createElement('div'); row.className = 'progress-entry'; row.dataset.done = String(item.done);
      const label = document.createElement('span'), progress = document.createElement('span');
      label.textContent = item.label;
      const n = item.target >= 1000 ? `${(item.value / 1000).toFixed(1)} / ${item.target / 1000} km` : `${item.value} / ${item.target}`;
      progress.textContent = item.done ? menuText.claimed : `${item.target ? `${n} · ` : ''}💎 ${item.reward}`;
      row.append(label, progress); box.append(row);
    }
  };
  section(dailyHeading(status.day), status.daily);
  section(achievementsHeading(status.achievements.filter((a) => a.done).length, status.achievements.length), status.achievements);
  $('progressDialog').showModal();
}
$('btn-progress').onclick = $('btn-pause-progress').onclick = (event) => openProgress(event.currentTarget);

function renderSlots() {
  const box = $('slotList');
  box.innerHTML = '';
  const slots = saveMgr.listMeta();
  $('btn-slot-import').disabled = slots.every((slot) => slot.exists);
  slots.forEach((s) => {
    const card = document.createElement('div');
    if (!s.exists) {
      card.className = 'slot-card empty';
      card.innerHTML = `<h4>${slotTitle(s.id + 1)}</h4><div style="font-size:30px">＋</div><div class="meta">${slotLabels.create}</div>`;
      card.onclick = () => shop.open();
    } else if (!s.data) {
      card.className = 'slot-card';
      const heading = document.createElement('h4'); heading.textContent = `${slotTitle(s.id + 1)} · ${slotLabels.unreadable}`;
      const remove = document.createElement('button'); remove.textContent = slotText.removeBroken;
      remove.onclick = () => { if (confirm(confirmBroken(s.id + 1))) { saveMgr.deleteSlot(s.id); renderSlots(); } };
      card.append(heading, remove);
    } else {
      const d = s.data;
      const spec = CAR_SPECS.find((x) => x.id === d.car) || CAR_SPECS[0];
      const wins = Object.values(d.raceLog).reduce((a, e) => a + (e.wins || 0), 0);
      card.className = 'slot-card';
      card.innerHTML = `
        <h4></h4>
        <div class="meta">🚗 ${spec.cn}</div>
        <div class="meta">💎 ${d.credits} ${slotLabels.credits} · 🛣 ${(d.odoTotal / 1000).toFixed(1)} km</div>
        <div class="meta">🏆 ${slotLabels.champion} ${wins} ${slotLabels.times} · ${new Date(d.lastPlayed).toLocaleString()}</div>
        <div class="acts">
          <button data-act="load">${slotLabels.load}</button>
          <button data-act="export">${slotLabels.backup}</button>
          <button data-act="rename" aria-label="${slotLabels.rename}">✏️</button>
          <button data-act="del" class="danger" aria-label="${slotLabels.remove}">🗑</button>
        </div>`;
      card.querySelector('h4').textContent = `${slotTitle(s.id + 1)} · ${d.name}`;
      card.querySelector('[data-act=export]').onclick = () => {
        const json = saveMgr.exportSlot(s.id);
        if (!json) { $('slot-status').textContent = slotText.exportError; return; }
        const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
        const link = document.createElement('a'); link.href = url; link.download = `neon-rush-slot-${s.id + 1}.json`;
        document.body.append(link); link.click(); link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
      };
      card.querySelector('[data-act=load]').onclick = (e) => {
        e.stopPropagation();
        $('saveSlots').style.display = 'none';
        startSlot(s.id);
      };
      card.querySelector('[data-act=rename]').onclick = (e) => {
        e.stopPropagation();
        const name = prompt(slotText.renamePrompt, d.name);
        if (name) { saveMgr.renameSlot(s.id, name); renderSlots(); }
      };
      card.querySelector('[data-act=del]').onclick = (e) => {
        e.stopPropagation();
        if (!confirm(confirmDelete(s.id + 1, d.name))) return;
        saveMgr.deleteSlot(s.id);
        if (game.slotId === s.id) { game.slotId = -1; game.bests = null; } // 卸档防误写
        updateMenuButtons();
        renderSlots();
      };
    }
    box.appendChild(card);
  });
}
$('btn-slot-import').onclick = () => $('slot-import-file').click();
$('slot-import-file').onchange = async (event) => {
  const input = event.currentTarget, file = input.files[0];
  input.value = '';
  if (!file) return;
  const status = $('slot-status');
  try {
    const result = file.size > MAX_BACKUP_BYTES ? { error: 'size' } : saveMgr.importSlot(await file.text());
    status.textContent = result.error ? importErrors[result.error] : importedSlot(result.id + 1);
    renderSlots();
  } catch { status.textContent = slotText.readError; }
};
$('btn-saves').onclick = () => { $('slot-status').textContent = ''; renderSlots(); $('menu').style.display = 'none'; $('saveSlots').style.display = 'flex'; };
$('btn-slots-back').onclick = () => { $('saveSlots').style.display = 'none'; $('menu').style.display = 'flex'; updateMenuButtons(); };
$('btn-continue').onclick = () => startSlot(saveMgr.lastSlot);
// 关页/切后台兜底存档（触发点 5）
window.addEventListener('beforeunload', () => game.save());
document.addEventListener('visibilitychange', () => {
  if (document.hidden) game.save();
  adaptive.notifyResize(false);
});
// 回主菜单后刷新「继续游戏」副标题（积分/里程可能已变化）
{
  const _toMenu = game.toMenu.bind(game);
  game.toMenu = () => { _toMenu(); upgradeTrafficModels(); updateMenuButtons(); };
}
// P15：车流/AI 的外观按登记的车型池热替换。每次回菜单时尝试，模板未就绪的下次再试。
// 只在 menu 状态执行，避免行驶中途换模（沿用 P14 的「菜单中替换」约束）。
function upgradeTrafficModels() {
  if (game.state !== 'menu') return;
  for (const [car, e] of trafficVisuals.entries) {
    if (e.applied) continue;
    if (PROCEDURAL_MODELS.has(e.modelId)) { trafficVisuals.upgrade(car, null); continue; } // 程序化车型（SUV/公交/出租车）无 GLB
    const t = getTemplate(e.modelId);
    if (t) trafficVisuals.upgrade(car, t);
  }
}
// Ferrari 就绪 → 触发一次替换；其余 GLB 预热完毕后（onSettled）再触发一次。
function onFerrariReady() {
  models.request('ferrari').then(upgradeTrafficModels);
}
updateMenuButtons(); // 初始亮「继续游戏」（有档时）

// ---- 主循环 ----
const photo = createPhoto({ camera, scene, renderer, composer, game, player, motionPreference: view.motionPreference,
  prepare() { adaptive.setSuspended(true); view.preparePhoto(); },
  restore() { adaptive.setSuspended(false); },
  render() {
    reflect?.(weather.wet, quality);
    composer.lens.set(0, weather.night, weather.wet, quality ? 1 : 0);
    volumetrics.update(weather, camera, false, !isMobile || quality);
    if (composer.enabled) composer.render();
    else renderer.render(scene, camera);
  },
});
const clock = new THREE.Clock();
function animate() {
  requestAnimationFrame(animate);
  const elapsed = clock.getDelta();
  if (photo.active) { photo.frame(elapsed); return; }
  const showroom = shop.active;
  const frameMs = elapsed * 1000;
  adaptive.recordFrame(frameMs, !showroom && !document.hidden && game.state === 'running');
  const dt = Math.min(elapsed, 0.05);
  pollInput(); // 每帧轮询输入：AUTO 油门/陀螺仪不依赖事件即可生效
  const shake = game.update(dt, input);
  view.update(dt, shake);
  game.roam.project(camera);
  updateTrafficSignals(game.state === 'running' ? dt : 0, camera);
  weather.update(dt, camera.position); // 天气：天穹/光照/雾/雨粒子/湿滑
  syncNight();
  player.wet = weather.wet;            // 雨天抓地下降（car.js 读取）
  player.snow = weather.snow;          // 雪天抓地再降（car.js gripWet 折算）
  player.updateFinish(showroom ? 0 : weather.wet * (1 - weather.snow));
  setRoadWet(weather.wet);             // Visual response depends on road material.
  setRoadSnow(weather.snow);           // 路面/地表积雪覆着
  const highFx = adaptive.highEffects();
  composer.lens.set(showroom ? -1 : view.shutter, weather.night, weather.wet, highFx ? 1 : 0);
  if (!showroom) {
    const glow = weather.night * (1 + .55 * weather.wet);
    composer.bloom.strength = highFx ? .18 + .115 * glow : .10 + .075 * glow;
  }
  renderer.toneMappingExposure = updateOutdoorLight(dt, weather, camera, showroom, rain.v);
  volumetrics.update(weather, camera, showroom, !isMobile || quality);
  rain.windshield(view.drivingView() && camera.near !== EXTERIOR_NEAR);
  if (showroom) {
    pedestrians.update(0, camera.position, true);
    // 展厅：固定 RoomEnvironment 室内反射（车漆不反户外天空），渲染车库场景
    if (composer.enabled) composer.render();
    else renderer.render(showroomScene, camera);
  } else {
    dust.update(dt);
    smoke.update(dt);
    spray.update(dt);
    scenery.update(dt, highFx); // 风机叶片等场景动画
    pedestrians.update(dt, camera.position, false);
    if (reflect) reflect(weather.wet, quality && adaptive.level === 0 && game.state !== 'menu' && camera.near === EXTERIOR_NEAR);
    if (composer.enabled) composer.render();
    else renderer.render(scene, camera);
  }
}
// The sample needs the actual street props, and builds once before the first frame.
world.addStorefronts(scenery.storefrontObstacles);
dressWindows(scene.getObjectByName('building-street-glazing'));
for (const id of ['building-street-glazing', 'p10-storefront-glazing', 'p10-storefront-lettering']) {
  const m = scene.getObjectByName(id)?.material;
  if (m) { m.emissive.setHex(0xffb768); nightWindows.push(m); }
}
const shopLights = dressBlocks(world, isMobile);
const cityFurniture = buildStreetFurniture(scene, world, scenery, isMobile);
const pedestrians = createPedestrians(scene, world, cityFurniture.obstacles, isMobile);
const pools = streetPools(world.group, scenery.streetLamps);
installVisibility(scene, traffic, isMobile);
const volumetrics = createVolumetrics(scene, updateSky.field, world, isMobile);
const updateOutdoorLight = createOutdoorLight(scene, updateSky.field, world, player, isMobile);
let reflect;
if (!isMobile && new URLSearchParams(location.search).get('planar') === '1') {
  import('./planar.js').then(({ createPlanar }) => {
    reflect = createPlanar(scene, renderer, camera);
  }).catch(err => console.warn('Planar preview unavailable', err));
}
animate();
// Yield until the menu overlay has faded before starting any background GLB.
setTimeout(() => {
  const ordered = CAR_SPECS.filter((spec) => spec.useGLB).sort((a, b) => a.price - b.price);
  models.warm(['ferrari', ...ordered.map((spec) => spec.id)]);
  if (!ferrariTemplate) onFerrariReady();
}, 1050);
// P15：全部 GLB 预热完毕 → 按车型池把车流换成最终外观（此时在菜单，可安全换模）
models.onIdle(upgradeTrafficModels);

// 调试/测试钩子：URL 带 #autotest 时自动走 开始自驾→选默认车→进自由漫游
if (location.hash.includes('autotest')) {
  const t = setInterval(() => {
    if (window.game) {
      clearInterval(t);
      $('btn-start').click();
      document.querySelector('#carCards .car-card').click();
    }
  }, 300);
}
window.game = game; // 供自动化测试操纵玩家位置/读取状态
window.nightDriving = nightDriving;
window.volumetrics = volumetrics;
window.cityLife = { furniture: cityFurniture, pedestrians };
window.weather = weather; // 调试钩子：force('rain') / force('snow') 强制变天
window.snowSystem = snow;  // 调试钩子：雪粒系统（QA 读取显隐/透明度）
window.scene = scene; // 调试钩子：定位渲染异常
window.scenery = scenery; // 调试钩子：QA 取景（路旁树位置）
window.camera = camera;
window.renderer = renderer;
window.composer = composer; // v2.21 调试钩子：GTAO/Bloom 开关与调参
window.adaptiveQuality = adaptive;

function syncViewport() {
  const w = Math.max(1, window.innerWidth);
  const h = Math.max(1, window.innerHeight);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  view.frameShowroom();
  adaptive.notifyResize(false);
  const pr = adaptive.pixelRatio();
  if (Math.abs(renderer.getPixelRatio() - pr) > 1e-4) renderer.setPixelRatio(pr);
  renderer.setSize(w, h);
  if (Math.abs(composer._pixelRatio - pr) > 1e-4) composer.setPixelRatio(pr);
  if (composer._width !== w || composer._height !== h) composer.setSize(w, h);
}
window.addEventListener('resize', syncViewport);
window.addEventListener('orientationchange', () => {
  syncViewport();
  setTimeout(syncViewport, 120);
});
window.visualViewport?.addEventListener('resize', syncViewport);

console.log('[racing] ready. quality =', quality);