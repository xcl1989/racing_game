// main.js — 启动装配：渲染器/场景/灯光 → 赛道/场景/车辆 → 主循环
import * as THREE from 'three';
import { dressBlocks, buildStreetFurniture, createPedestrians, streetPools } from './city-life.js';
import { officeNight } from './biomes.js';
import { dressWindows } from './p10-storefronts.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'; // eslint-disable-line
import { buildTrack } from './track.js';
import { buildScenery } from './scenery.js';
import { PlayerCar, AICar, loadCarTemplate } from './car.js';
import { createModelQueue } from './model-queue.js';
import { DustSystem, WheelSpray, SmokeSystem, SkidMarks, RainSystem, createComposer, EngineAudio } from './fx.js';
import { initInput, input, gyroState, toggleGyro, pollInput } from './input.js';
import { Game } from './game.js';
import { buildWorld } from './world.js';
import { prepareTraffic } from './traffic.js';
import { createCityTrafficRouting } from './traffic-routing.js';
import { upgradeRealism } from './realism.js';
import { setRoadWet, setRoadSnow } from './roads.js';
import { installVisibility } from './visibility.js';
import { createOutdoorLight } from './outdoor-light.js';
import { createSky } from './sky.js';
import { createWeather, LIGHTING_MODES, WEATHER_TYPES } from './weather.js';
import { SnowSystem } from './snow.js';
import { createOutdoorEnvironment, SUN_OFFSET } from './environment.js';
import { createNightDriving } from './night-driving.js';
import { createVolumetrics } from './volumetrics.js';
import { CAR_SPECS } from './cars.js';
import { createPhoto } from './photo.js';
import { createAdaptiveQuality } from './adaptive-quality.js';
import { createCockpit } from './cockpit.js';
import { DECALS } from './decals.js';
import { createTrafficVisuals, TRAFFIC_POOLS, PROCEDURAL_MODELS } from './traffic-visuals.js';
import { buildLandmarks, findLandmarkSpot } from './landmarks.js';
import { buildTrickSpots, buildTrickMarkers } from './tricks.js';
import { damp, angleDelta } from './steering.js';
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
setProgress(4, '正在启动引擎…');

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

const EXTERIOR_NEAR = 0.5;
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
setProgress(18, '正在铺设环道与土路肩…');
const track = buildTrack(scene);
setProgress(30, '正在生成高速公路与城市街区…');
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
].filter((s) => s && Number.isFinite(s.x));
const landmarks = buildLandmarks(scene, world, landmarkSpots);
// P16.2 路边微玩法：测速相机 ×4 / 漂移区 ×3 / 跳远点 ×1（自动触发，无需报名）
const trickSpots = buildTrickSpots(world);
buildTrickMarkers(scene, trickSpots);
setProgress(44, '正在种植森林与摆放岩石…');
const scenery = buildScenery(scene, track, world, !isMobile);
setProgress(58, '正在架设护栏与路牌…');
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
setProgress(64, '正在调运车辆…');
await models.request(bootSpec.id, ({ loaded, total }) => {
  bootBytes.loaded = Math.max(bootBytes.loaded, loaded);
  bootBytes.total = Math.max(bootBytes.total, total);
  if (bootBytes.total) setProgress(64 + 22 * Math.min(1, bootBytes.loaded / bootBytes.total));
});
setProgress(88, '正在热车…');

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
      traffic.push(car);
      // 登记车型意图（rough: 乡道/野径/盘山 → SUV 为主；road: 城区/高速/国道 → 轿车混行）
      trafficVisuals.assign(car, ROUTE_CLASS_OF(route), name, traffic.length - 1);
    }
  };
  T(world.highway, 7, [26, 33], -2.6, true, 'highway'); // 高速双向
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
  onNotice: (n) => game.toast(`天气转${n}了`, 2600),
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
  const outdoors = !showroom && game.state !== 'menu';
  player.setNightTail(outdoors ? night : 0);
  const fogBoost = THREE.MathUtils.clamp((420 - (scene.fog?.far ?? 2500)) / 260, 0, 1);
  const airScatter = Math.min(1.4, weather.wet * 0.9 + weather.snow * 0.65 + fogBoost * 1.1);
  nightDriving.update(player, night, quality && !isMobile, outdoors && lightsEnabled, airScatter, camera.near !== EXTERIOR_NEAR);
  scenery.lampHeadMaterial.emissiveIntensity = 0.09 + night * 2.15;
  for (const m of nightWindows) m.emissiveIntensity = night * 0.30;
};
nightDriving.sync = syncNight;
// 加载完成：进度拉满 + 淡出遮罩（menu 已由 toMenu() 显示）
setProgress(100, '准备发车！');
{
  const ld = $('loading');
  setTimeout(() => {
    ld.classList.add('done');
    setTimeout(() => ld.remove(), 700);
  }, 350);
}
initInput({
  pause: () => { if (!showroom) game.togglePause(); },
  camera: cycleCamera,
  recover: recoverToRoad,
  gamepad: (id) => game.toast(`已连接手柄：${id}`, 2400),
  gyro: syncSettings,
});

// ---- 车型选择（v2.14 Forza 式单车展厅）----
// 选车面板打开期间 showroom=true：相机切环绕展示（慢速自转 + 画布拖拽旋转），
// 切换车型用缓存模板即时重建玩家车模；确认后照常 startMode('free')。
// 兼容层：#carCards 里保留隐藏 .car-card（autotest 钩子与全部测试脚本点击它进游戏）。
let carIdx = 0;
let showroom = false;
// ---- v2.14 车库展厅：独立 Scene（不渲染主世界），霓虹灯带 + 反光地板 + 中央展台 ----
// 渲染时把 composer 的 RenderPass.scene 热切到本场景（bloom 辉光作用于灯带），
// 环境反射与主场景共享（weather 重烘 PMREM 后每帧同步引用，车漆反射天空不棚拍）
// ---- v2.14.2 写实车库展厅：混凝土空间 + 钢梁屋顶 + 工作灯 + 卷帘门 + 自然窗光 ----
// 独立 Scene（不渲染主世界），RenderPass 热切渲染；环境反射用 RoomEnvironment（中性室内，车漆不反天空）
const showroomScene = new THREE.Scene(); // v2.16.1 补声明：原代码直接使用未声明（ReferenceError 页面起不来）
{
  // --- 程序纹理：混凝土地面 / 卷帘门 / 横幅 ---
  function concreteTexture() {
    const c = document.createElement('canvas');
    c.width = c.height = 512;
    const x = c.getContext('2d');
    x.fillStyle = '#8e8c86';
    x.fillRect(0, 0, 512, 512);
    for (let k = 0; k < 2600; k++) { // 混凝土颗粒噪声
      const g = 120 + Math.random() * 40;
      x.fillStyle = `rgba(${g},${g - 4},${g - 10},${0.12 + Math.random() * 0.1})`;
      x.fillRect(Math.random() * 512, Math.random() * 512, 2 + Math.random() * 3, 2 + Math.random() * 3);
    }
    for (let k = 0; k < 14; k++) { // 深浅污渍斑
      x.fillStyle = `rgba(40,40,38,${0.04 + Math.random() * 0.08})`;
      x.beginPath();
      x.ellipse(Math.random() * 512, Math.random() * 512, 20 + Math.random() * 70, 14 + Math.random() * 50, Math.random() * 3, 0, 7);
      x.fill();
    }
    x.strokeStyle = 'rgba(50,50,48,0.85)'; // 板缝（对应世界 4m 一格）
    x.lineWidth = 3;
    x.strokeRect(1, 1, 510, 510);
    x.beginPath(); x.moveTo(256, 0); x.lineTo(256, 512); x.moveTo(0, 256); x.lineTo(512, 256); x.stroke();
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    return t;
  }
  function doorTexture() {
    const c = document.createElement('canvas');
    c.width = 512; c.height = 384;
    const x = c.getContext('2d');
    for (let k = 0; k < 12; k++) { // 卷帘横板（明暗条 + 高光边）
      const y = k * 32;
      x.fillStyle = k % 2 ? '#71757a' : '#7d8186';
      x.fillRect(0, y, 512, 32);
      x.fillStyle = 'rgba(255,255,255,0.14)';
      x.fillRect(0, y, 512, 3);
      x.fillStyle = 'rgba(0,0,0,0.28)';
      x.fillRect(0, y + 29, 512, 3);
    }
    x.fillStyle = 'rgba(0,0,0,0.15)';
    for (let k = 0; k < 40; k++) x.fillRect(Math.random() * 512, Math.random() * 384, 2, 10 + Math.random() * 30);
    return new THREE.CanvasTexture(c);
  }
  function bannerTexture() {
    const c = document.createElement('canvas');
    c.width = 1024; c.height = 224;
    const x = c.getContext('2d');
    x.fillStyle = '#151c2c';
    x.fillRect(0, 0, 1024, 224);
    x.fillStyle = '#2ee6ff';
    x.fillRect(0, 0, 1024, 10);
    x.fillRect(0, 214, 1024, 10);
    x.fillStyle = '#e8f4ff';
    x.font = '900 88px sans-serif';
    x.textAlign = 'center';
    x.fillText('NEON RUSH GARAGE', 512, 142);
    return new THREE.CanvasTexture(c);
  }

  // --- 空间：32×24m 混凝土房间，墙高 7m ---
  const ROOM = { x: 16, z: 12, h: 7 };
  const concrete = concreteTexture();
  const wallTex = concreteTexture();
  wallTex.repeat.set(4, 1.4);
  concrete.repeat.set(8, 6);
  // 四墙+顶底用内翻盒一次成型，地板/天花板单独贴混凝土面覆盖
  const shell = new THREE.Mesh(
    new THREE.BoxGeometry(ROOM.x * 2 + 1, ROOM.h, ROOM.z * 2 + 1),
    new THREE.MeshStandardMaterial({ map: wallTex, roughness: 0.95, metalness: 0, side: THREE.BackSide })
  );
  shell.position.y = ROOM.h / 2;
  showroomScene.add(shell);
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(ROOM.x * 2, ROOM.z * 2),
    new THREE.MeshStandardMaterial({ map: concrete, roughness: 0.92, metalness: 0.05 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  showroomScene.add(floor);
  const ceil = new THREE.Mesh(
    new THREE.PlaneGeometry(ROOM.x * 2, ROOM.z * 2),
    new THREE.MeshStandardMaterial({ color: 0x3c3e40, roughness: 0.95 })
  );
  ceil.rotation.x = Math.PI / 2;
  ceil.position.y = ROOM.h - 0.02;
  showroomScene.add(ceil);

  // --- 屋顶钢梁 + 长条工作灯（暖白）---
  const beamMat = new THREE.MeshStandardMaterial({ color: 0x4a4e55, roughness: 0.6, metalness: 0.6 });
  const lampMat = new THREE.MeshStandardMaterial({ color: 0xd9dce0, emissive: 0xffe9c8, emissiveIntensity: 1.15 });
  for (const z of [-6, -2, 2, 6]) {
    const beam = new THREE.Mesh(new THREE.BoxGeometry(ROOM.x * 2 + 0.8, 0.4, 0.55), beamMat);
    beam.position.set(0, ROOM.h - 0.3, z);
    showroomScene.add(beam);
    for (const lx of [-6, 6]) { // 每根梁下挂两段灯条
      const lamp = new THREE.Mesh(new THREE.BoxGeometry(5.5, 0.14, 0.4), lampMat);
      lamp.position.set(lx, ROOM.h - 0.75, z);
      showroomScene.add(lamp);
      const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.7, 6), beamMat);
      rod.position.set(lx, ROOM.h - 0.35, z);
      showroomScene.add(rod);
    }
  }

  // --- 正面卷帘门（含门框）---
  const door = new THREE.Mesh(
    new THREE.PlaneGeometry(11, 5.6),
    new THREE.MeshStandardMaterial({ map: doorTexture(), roughness: 0.55, metalness: 0.55 })
  );
  door.position.set(0, 2.8, ROOM.z - 0.05);
  showroomScene.add(door);
  const frameMat = new THREE.MeshStandardMaterial({ color: 0x3a3f46, roughness: 0.6, metalness: 0.5 });
  for (const fx of [-5.7, 5.7]) {
    const jamb = new THREE.Mesh(new THREE.BoxGeometry(0.5, 5.8, 0.35), frameMat);
    jamb.position.set(fx, 2.9, ROOM.z - 0.15);
    showroomScene.add(jamb);
  }
  const lintel = new THREE.Mesh(new THREE.BoxGeometry(12, 0.5, 0.35), frameMat);
  lintel.position.set(0, 5.65, ROOM.z - 0.15);
  showroomScene.add(lintel);

  // --- 后墙三扇天光窗（自然光感；框用四条细边避免厚框挡住发光窗面）---
  const wfMat = frameMat;
  for (const wx of [-7, 0, 7]) {
    const win = new THREE.Mesh(
      new THREE.PlaneGeometry(5.5, 2.6),
      new THREE.MeshStandardMaterial({ color: 0xdfe9f5, emissive: 0xcfe0f2, emissiveIntensity: 0.85 })
    );
    win.position.set(wx, 4.6, -(ROOM.z - 0.06));
    win.rotation.y = Math.PI;
    showroomScene.add(win);
    const dims = [[5.9, 0.18, 3.15, 4.6], [5.9, 0.18, 6.05, 4.6], [0.18, 3.0, wx - 2.95, 4.6], [0.18, 3.0, wx + 2.95, 4.6]];
    for (const [bw, bh, px, py] of dims) {
      const bar = new THREE.Mesh(new THREE.BoxGeometry(bw, bh, 0.2), wfMat);
      bar.position.set(px, py, -(ROOM.z - 0.15));
      showroomScene.add(bar);
    }
  }

  // --- 横幅（左墙）---
  const banner = new THREE.Mesh(
    new THREE.PlaneGeometry(11, 2.4),
    new THREE.MeshStandardMaterial({ map: bannerTexture(), roughness: 0.8, emissive: 0x223344, emissiveIntensity: 0.25 })
  );
  banner.position.set(-(ROOM.x - 0.05), 4.4, 0);
  banner.rotation.y = Math.PI / 2;
  showroomScene.add(banner);

  // --- 道具：轮胎堆 / 油桶 / 工具柜 / 立式备胎 ---
  const tireMat = new THREE.MeshStandardMaterial({ color: 0x191b1e, roughness: 0.92 });
  const tireGeo = new THREE.TorusGeometry(0.52, 0.24, 10, 20);
  tireGeo.rotateX(Math.PI / 2);
  const tirePos = [[10.2, -8.6, 0], [10.2, -8.6, 1], [11.4, -8.4, 0], [11.4, -8.4, 1], [10.8, -8.5, 2]];
  for (const [tx, tz, lvl] of tirePos) {
    const tire = new THREE.Mesh(tireGeo, tireMat);
    tire.position.set(tx, 0.28 + lvl * 0.52, tz);
    tire.rotation.y = Math.random() * Math.PI;
    tire.castShadow = true;
    showroomScene.add(tire);
  }
  const barrelMat = new THREE.MeshStandardMaterial({ color: 0x9e2f2a, roughness: 0.6, metalness: 0.3 });
  for (const [bx, bz, bh] of [[13.5, -6.5, 0], [13.5, -6.5, 1], [12.2, -6.2, 0]]) {
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 1.15, 16), barrelMat);
    barrel.position.set(bx, 0.58 + bh * 1.15, bz);
    barrel.castShadow = true;
    showroomScene.add(barrel);
  }
  const cab = new THREE.Mesh(
    new THREE.BoxGeometry(5, 2.1, 1.1),
    new THREE.MeshStandardMaterial({ color: 0x8a3328, roughness: 0.55, metalness: 0.35 })
  );
  cab.position.set(6, 1.05, -(ROOM.z - 0.75));
  cab.castShadow = true;
  showroomScene.add(cab);
  for (let k = 0; k < 4; k++) { // 工具柜抽屉拉手线
    const pull = new THREE.Mesh(new THREE.BoxGeometry(4.2, 0.06, 0.08),
      new THREE.MeshStandardMaterial({ color: 0x2a2d31, roughness: 0.4, metalness: 0.7 }));
    pull.position.set(6, 0.5 + k * 0.42, -(ROOM.z - 0.18));
    showroomScene.add(pull);
  }

  // --- 中央展台：混凝土转盘 + 白色画线车位圈 ---
  const dais = new THREE.Mesh(
    new THREE.CylinderGeometry(2.9, 3.05, 0.16, 48),
    new THREE.MeshStandardMaterial({ color: 0x9b9993, roughness: 0.85 })
  );
  dais.position.y = 0.08;
  dais.receiveShadow = true;
  showroomScene.add(dais);
  const line = new THREE.Mesh(
    new THREE.RingGeometry(2.55, 2.75, 48),
    new THREE.MeshStandardMaterial({ color: 0xd8d5cc, roughness: 0.8, side: THREE.DoubleSide })
  );
  line.rotation.x = -Math.PI / 2;
  line.position.y = 0.17;
  showroomScene.add(line);

  // --- 灯光：4 盏暖白工作灯（均匀）+ 主聚光（阴影）+ 窗光斜射 ---
  const workLamps = [];
  for (const z of [-6, -2, 2, 6]) {
    const pl = new THREE.PointLight(0xffead5, 17, 0, 2);
    pl.position.set(0, ROOM.h - 0.9, z);
    showroomScene.add(pl);
    workLamps.push(pl);
  }
  const key = new THREE.SpotLight(0xfff5e9, 118, 0, 0.68, 0.65, 2);
  key.position.set(3, ROOM.h - 0.4, 4);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.bias = -0.0004;
  showroomScene.add(key, key.target);
  const winLight = new THREE.DirectionalLight(0xdfe8f2, 0.62);
  winLight.position.set(-4, 6, -14);
  winLight.target.position.set(2, 0, 6);
  showroomScene.add(winLight, winLight.target);
  showroomScene.add(new THREE.HemisphereLight(0x4a4d52, 0x35342f, 0.42));
}

// 展厅环境反射：RoomEnvironment 中性室内（车漆反射真实、不反户外天空）
// RoomEnvironment 已在文件头 import（line 3）—— 重复 import 会导致整模块解析失败
const studioProbe = new RoomEnvironment();
const showroomEnv = pmrem.fromScene(studioProbe, 0.04);
studioProbe.traverse((object) => {
  object.geometry?.dispose();
  object.material?.dispose();
});
showroomScene.environment = showroomEnv.texture;

function frameShowroom() {
  if (!showroom) { camera.clearViewOffset(); return; }
  const w = innerWidth, h = innerHeight;
  const sideBySide = w > h && h <= 460;
  camera.setViewOffset(w, h, sideBySide ? -w * .21 : 0, sideBySide ? 0 : h * .10, w, h);
}

function applyAdaptiveRender() {
  const pr = adaptive.pixelRatio();
  if (Math.abs(renderer.getPixelRatio() - pr) > 1e-4) renderer.setPixelRatio(pr);
  if (Math.abs(composer._pixelRatio - pr) > 1e-4) composer.setPixelRatio(pr);
  syncRenderProfile();
}

function syncRenderProfile() {
  const highFx = adaptive.highEffects();
  composer.renderPass.scene = showroom ? showroomScene : scene;
  if (composer.gtao) composer.gtao.enabled = adaptive.allowGTAO() && !showroom;
  composer.bloom.enabled = !showroom;
  composer.bloom.strength = highFx ? 0.18 : 0.10;
  composer.lens.set(showroom ? -1 : shutter, weather.night, weather.wet, highFx ? 1 : 0);
  if (!showroom) {
    const glow = weather.night * (1 + .55 * weather.wet);
    composer.bloom.strength = highFx ? .18 + .115 * glow : .10 + .075 * glow;
  }
  renderer.toneMappingExposure = showroom ? 0.82 : weather.exposure;
}

function renderCarInfo(spec) {
  // v2.20 属性条动态归一：分母不再硬编码（旧 norm 随参数上调溢出失真），
  // 改为按全库 min~max 拉开映射到 12%~100% —— 以后调参永远自适应
  const stats = [['极速', 'topSpeed'], ['加速', 'accel'], ['刹车', 'brake'], ['操控', 'grip'], ['越野', 'offroad']];
  const bar = (label, key) => {
    const vs = CAR_SPECS.map((s) => s[key]);
    const lo = Math.min(...vs), hi = Math.max(...vs);
    const ratio = key === 'offroad' ? (spec.offroad ?? .25) : (spec[key] - lo) / (hi - lo);
    const w = Math.round(12 + 88 * ratio);
    return `
    <div class="stat"><span class="k">${label}</span>
      <span class="track"><span class="fill" style="width:${w}%"></span></span>
    </div>`;
  };
  const kmh = Math.round(spec.topSpeed * 3.6);
  $('carName').innerHTML = `${spec.name}<i id="carChip" style="background:#${spec.color.toString(16).padStart(6, '0')}"></i>`;
  $('carTone').textContent = `${spec.tone} · 极速 ${kmh} km/h`;
  // v2.32 车店价格行：new 模式隐藏；shop 模式按 所拥有/买得起/买不起 三态
  const priceEl = $('carPrice');
  if (selectPurpose === 'shop') {
    priceEl.style.display = 'block';
    if (game.owns(spec.id)) { priceEl.textContent = '✓ 已入库'; priceEl.className = 'owned'; }
    else if (game.credits >= spec.price) { priceEl.textContent = `🛒 ${spec.price} 💎`; priceEl.className = ''; }
    else { priceEl.textContent = `🔒 ${spec.price} 💎（还差 ${spec.price - game.credits}）`; priceEl.className = 'locked'; }
  } else priceEl.style.display = 'none';
  $('carStats').innerHTML = stats.map(([l, k]) => bar(l, k)).join('');
  const dots = $('carDots').children;
  for (let i = 0; i < dots.length; i++) dots[i].classList.toggle('on', i === carIdx);
  // 确认按钮三态（同价格行语义）
  const go = $('btn-carGo');
  if (spec.useGLB && !models.isSettled(spec.id)) { go.textContent = '车模调运中…'; go.disabled = true; }
  else if (selectPurpose === 'new' || game.owns(spec.id)) { go.textContent = selectPurpose === 'new' ? '✓ 开上它' : '✓ 换这辆'; go.disabled = false; }
  else if (game.credits >= spec.price) { go.textContent = `🛒 购买 ${spec.price} 💎`; go.disabled = false; }
  else { go.textContent = `🔒 ${spec.price} 💎`; go.disabled = true; }
}

const paints = [
  ['深红', '#8f1420'], ['海湾蓝', '#2f5f7d'], ['珍珠白', '#f4f6f8'],
  ['曜岩黑', '#24282d'], ['烈焰橙', '#c2621a'], ['竞速黄', '#f0a80a'], ['原厂', null],
];
let paintDraft;
let decalDraft;
let garagePose = null;

function renderDecals() {
  const box = $('carDecals'), car = player.spec.id;
  box.hidden = selectPurpose !== 'shop';
  box.style.display = box.hidden ? 'none' : 'flex';
  player.setDecal(decalDraft[car]);
  if (box.hidden) return;
  box.replaceChildren();
  for (const decal of [{ id: '', label: '无贴花', price: 0 }, ...DECALS]) {
    const button = document.createElement('button');
    const owned = !decal.id || game.decalOwned.includes(decal.id);
    button.textContent = owned ? decal.label : `${decal.label} · ${decal.price} 💎`;
    button.disabled = !owned && game.credits < decal.price;
    button.setAttribute('aria-pressed', String(decal.id === (decalDraft[car] ?? '')));
    button.onclick = () => {
      if (!owned && !game.buyDecal(decal.id)) return;
      if (!owned) game.toast(`已购入「${decal.label}」 · 适用于车库所有座驾`);
      if (decal.id) decalDraft[car] = decal.id;
      else delete decalDraft[car];
      renderDecals();
      renderCarInfo(player.spec);
      box.querySelector('[aria-pressed="true"]')?.focus();
    };
    box.append(button);
  }
}

function renderPaint() {
  const id = player.spec.id;
  const choice = paintDraft[id] ?? null;
  const color = player.setPaint(choice) ? choice : null;
  $('carChip').style.background = color || '#' + player.spec.color.toString(16).padStart(6, '0');
  [...$('carPaints').children].forEach((button, i) => {
    button.setAttribute('aria-pressed', String(paints[i][1] === color));
  });
}

for (const [name, color] of paints) {
  const button = document.createElement('button');
  button.type = 'button';
  button.title = name;
  button.setAttribute('aria-label', name);
  if (color) button.style.setProperty('--paint', color);
  else button.textContent = name;
  button.onclick = () => {
    if (!player.setPaint(color)) { game.toast('该车保留原厂涂装'); return; }
    paintDraft[player.spec.id] = color;
    renderPaint();
  };
  $('carPaints').appendChild(button);
}

let previewRequest = 0;
function showCar(idx) {
  carIdx = (idx + CAR_SPECS.length) % CAR_SPECS.length;
  const spec = CAR_SPECS[carIdx];
  const epoch = ++previewRequest;
  const template = spec.useGLB ? getTemplate(spec.id) : null;
  player.applySpec(spec, template);
  renderCarInfo(spec);
  renderPaint();
  renderDecals();
  if (!spec.useGLB || models.isSettled(spec.id)) return;
  return models.request(spec.id).then((loaded) => {
    if (!showroom || epoch !== previewRequest) return;
    if (loaded) player.applySpec(spec, loaded);
    if (!player.setPaint(paintDraft[spec.id])) delete paintDraft[spec.id];
    renderCarInfo(spec);
    renderPaint();
    renderDecals();
  });
}

// ---- v2.32 展厅用途：'new'=新存档选首车（免费入库） / 'shop'=车店（购买+换车）----
let selectPurpose = 'new';
let garageReturn = null; // 'pause'=从暂停菜单进店，关店回暂停；null=主菜单进店，关店回菜单

function closeSelectUI() {
  previewRequest++;
  $('carSelect').style.display = 'none';
  showroomExit();
}

// 进自由漫游（新档/读档/换车后），有存档位置则传回原地
function enterFree(spec, msg) {
  game.startMode('free');
  const pos = game._savedPos;
  if (pos) {
    player.reset(new THREE.Vector3(pos.x, game.heightAt(pos), pos.z), pos.yaw);
    if (!track.isOffroad(player.pos, -1).off) game.lastRoadPos.copy(player.pos);
  }
  $('mode-val').textContent = `自由漫游 · ${spec.name}`;
  game.toast(msg, 3200);
  updateMenuButtons();
}

function confirmCar() {
  const spec = CAR_SPECS[carIdx];
  if (!showroom || (spec.useGLB && !models.isSettled(spec.id))) return;
  if (selectPurpose === 'new') {
    // 新存档：首车免费入库 → 建槽 → 出发
    const slotId = saveMgr.createSlot(spec.id, paintDraft[spec.id]);
    if (slotId < 0) { game.toast('存档已满（3 个），请先在「存档管理」删除旧档', 3200); return; }
    game.attachSave(slotId, saveMgr.read(slotId), saveMgr);
    closeSelectUI();
    enterFree(spec, `🗂 新存档已创建 · ${spec.name} 免费入库`);
    return;
  }
  // 车店：未拥有先购（余额不足由按钮置灰兜底，这里双保险），再换驾
  if (!game.owns(spec.id) && !game.buy(spec)) return;
  game.carId = spec.id;
  if (paintDraft[spec.id]) game.paint[spec.id] = paintDraft[spec.id];
  else delete game.paint[spec.id];
  if (decalDraft[spec.id]) game.decals[spec.id] = decalDraft[spec.id];
  else delete game.decals[spec.id];
  game.syncPowertrain();
  game.save();
  closeSelectUI();
  if (garageReturn === 'pause') {
    restoreGaragePose();
    garageReturn = null;
    $('pauseMenu').style.display = 'flex';
    game.toast(`已换驾 ${spec.name} · 💎 余额 ${game.credits}`, 2400);
  } else {
    enterFree(spec, `已驾驶 ${spec.name} — 开到彩色光柱可参加比赛`);
  }
}

// 退出展厅：车模移回主场景 + RenderPass 切回（位置由 startMode/toMenu 的 reset 处理）
function showroomExit() {
  showroom = false;
  frameShowroom();
  player.group.visible = true;
  scene.add(player.group);
  syncRenderProfile();
}

function buildCarCards() { // 兼容层：隐藏卡片，onclick 走确认逻辑（测试点击入口）
  const box = $('carCards');
  box.innerHTML = '';
  CAR_SPECS.forEach((spec, i) => {
    const card = document.createElement('button');
    card.className = 'car-card';
    card.textContent = spec.name;
    card.onclick = async () => {
      const pending = showCar(i);
      const epoch = previewRequest;
      if (pending) await pending;
      if (epoch === previewRequest) confirmCar();
    };
    box.appendChild(card);
  });
  const dots = $('carDots');
  dots.innerHTML = '';
  CAR_SPECS.forEach(() => dots.appendChild(document.createElement('i')));
}

function restoreGaragePose() {
  if (!garagePose) return;
  Object.assign(player, garagePose.motion);
  player.pos.copy(garagePose.pos);
  player.syncMesh();
  garagePose = null;
}

function openCarSelect(purpose = 'new') {
  if (showroom) return;
  selectPurpose = purpose;
  if (purpose === 'shop' && garageReturn !== 'pause' && game.slotId !== saveMgr.lastSlot) {
    const last = saveMgr.read(saveMgr.lastSlot);
    if (!last) return;
    game.attachSave(saveMgr.lastSlot, last, saveMgr);
  }
  paintDraft = purpose === 'shop' ? { ...game.paint } : {};
  decalDraft = purpose === 'shop' ? { ...game.decals } : {};
  if (purpose === 'shop') carIdx = CAR_SPECS.indexOf(specFor(game.carId));
  if (garageReturn === 'pause') {
    const fields = ['yaw', 'travelYaw', 'slip', 'speed', 'driftYaw', 'steerSm', 'throttleSm',
      'bodyRoll', 'bodyPitch', 'bodyRollVel', 'bodyPitchVel', 'latGSm', 'accelSm', 'yawRate', 'hint', 'offroad', 'surf'];
    garagePose = { pos: player.pos.clone(), motion: Object.fromEntries(fields.map((key) => [key, player[key]])) };
  }
  buildCarCards();
  $('menu').style.display = 'none';
  $('saveSlots').style.display = 'none';
  $('pauseMenu').style.display = 'none'; // 从暂停进车店时收起暂停面板
  $('carSelect').style.display = 'flex';
  showroom = true;
  frameShowroom();
  look.yaw = 0; look.pitch = 0; // 展厅视角回正
  // 车模挂进展厅场景、落座展台；RenderPass 热切渲染目标（真实车库 bloom 调弱）
  showroomScene.add(player.group);
  player.group.visible = true;
  player.reset({ x: 0, y: 0.17, z: 0 }, Math.PI / 2);
  syncRenderProfile();
  showCar(carIdx);
}
$('btn-start').onclick = () => openCarSelect('new');
$('btn-carBack').onclick = () => {
  closeSelectUI();
  const spec = specFor(game.carId);
  player.applySpec(spec, getTemplate(spec.id));
  player.setPaint(game.paint[spec.id]);
  player.setDecal(game.decals[spec.id]);
  if (garageReturn === 'pause') {
    restoreGaragePose();
    garageReturn = null;
    $('pauseMenu').style.display = 'flex';
  } else {
    // The preview is at the showroom origin, never a free-roam save point.
    $('menu').style.display = 'flex';
    player.reset(track.startPos, track.startYaw);
  }
};
$('btn-carPrev').onclick = () => showCar(carIdx - 1);
$('btn-carNext').onclick = () => showCar(carIdx + 1);
// v2.16 调试钩子：自动化验收切车 / 展厅环绕视角（只读上层状态，不改玩法）
window.carDebug = {
  specs: CAR_SPECS,
  get templates() { return Object.fromEntries(CAR_SPECS.map(({ id }) => [id, getTemplate(id)])); },
  getTemplate,
  open: () => openCarSelect(),
  show: (i) => showCar(i),
  close: closeSelectUI,
  orbit: (yaw) => { look.yaw = yaw; look.pitch = 0; }, // 展厅环绕角：0=车尾, π=车头
  wheels: () => player.wheels,
  idx: () => carIdx,
};
$('btn-carGo').onclick = confirmCar;
// 键盘左右切换（展厅内）
window.addEventListener('keydown', (e) => {
  if (!showroom || e.repeat || e.altKey || e.ctrlKey || e.metaKey) return;
  if (e.key === 'ArrowLeft') showCar(carIdx - 1);
  else if (e.key === 'ArrowRight') showCar(carIdx + 1);
  else if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) confirmCar();
});

// 菜单上的特效/声音开关（v2.22 语义：档位切换 像素比 + GTAO + Bloom 强度，Bloom 两端常开）
function syncSettings() {
  const labels = { quality: `特效: ${quality ? '高' : '低'}`,
    adaptive: `自适应: ${adaptive.enabled ? '开' : '关'}`,
    lighting: `光照: ${LIGHTING_MODES[weather.mode]}`, headlights: `车灯: ${lightsEnabled ? '自动' : '关'}`,
    sound: `声音: ${audio.enabled ? '开' : '关'}`, gyro: `陀螺仪: ${gyroState.enabled ? '开' : '关'}` };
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
    else if (r.on) game.toast('倾斜手机回正，开启瞬间的握持姿态 = 回正位', 3000);
    else game.toast('陀螺仪已关闭，改用虚拟按键', 2000);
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
  enterFree(spec, `📂 已读取「${data.name}」 · 继续你的旅程`);
}

function openProgress(opener) {
  if (opener.id === 'btn-progress') {
    const data = saveMgr.read(saveMgr.lastSlot);
    if (!data) return;
    if (game.slotId !== saveMgr.lastSlot) game.attachSave(saveMgr.lastSlot, data, saveMgr);
  }
  if (game.slotId < 0) { game.toast('新建或读取存档后即可参加挑战'); return; }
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
      progress.textContent = item.done ? '✓ 已领取' : `${item.target ? `${n} · ` : ''}💎 ${item.reward}`;
      row.append(label, progress); box.append(row);
    }
  };
  section(`今日挑战 · ${status.day}`, status.daily);
  section(`成就 · ${status.achievements.filter((a) => a.done).length} / ${status.achievements.length}`, status.achievements);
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
      card.innerHTML = `<h4>存档 ${s.id + 1}</h4><div style="font-size:30px">＋</div><div class="meta">新存档 · 选一辆首车出发</div>`;
      card.onclick = () => openCarSelect('new');
    } else if (!s.data) {
      card.className = 'slot-card';
      const heading = document.createElement('h4'); heading.textContent = `存档 ${s.id + 1} · 无法读取`;
      const remove = document.createElement('button'); remove.textContent = '删除损坏存档';
      remove.onclick = () => { if (confirm(`确定删除损坏的存档 ${s.id + 1}？`)) { saveMgr.deleteSlot(s.id); renderSlots(); } };
      card.append(heading, remove);
    } else {
      const d = s.data;
      const spec = CAR_SPECS.find((x) => x.id === d.car) || CAR_SPECS[0];
      const wins = Object.values(d.raceLog).reduce((a, e) => a + (e.wins || 0), 0);
      card.className = 'slot-card';
      card.innerHTML = `
        <h4></h4>
        <div class="meta">🚗 ${spec.cn}</div>
        <div class="meta">💎 ${d.credits} 积分 · 🛣 ${(d.odoTotal / 1000).toFixed(1)} km</div>
        <div class="meta">🏆 冠军 ${wins} 次 · ${new Date(d.lastPlayed).toLocaleString()}</div>
        <div class="acts">
          <button data-act="load">▶ 继续</button>
          <button data-act="export">导出</button>
          <button data-act="rename" aria-label="重命名">✏️</button>
          <button data-act="del" class="danger" aria-label="删除存档">🗑</button>
        </div>`;
      card.querySelector('h4').textContent = `存档 ${s.id + 1} · ${d.name}`;
      card.querySelector('[data-act=export]').onclick = () => {
        const json = saveMgr.exportSlot(s.id);
        if (!json) { $('slot-status').textContent = '无法导出此存档'; return; }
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
        const name = prompt('存档名称：', d.name);
        if (name) { saveMgr.renameSlot(s.id, name); renderSlots(); }
      };
      card.querySelector('[data-act=del]').onclick = (e) => {
        e.stopPropagation();
        if (!confirm(`确定删除「存档 ${s.id + 1} · ${d.name}」？不可恢复！`)) return;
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
    status.textContent = result.error ? ({ size: '备份文件太大', format: '不是受支持的 NEON RUSH 备份',
      full: '暂无空槽，未覆盖任何存档', storage: '浏览器存储不可用' })[result.error] : `已导入到存档 ${result.id + 1}`;
    renderSlots();
  } catch { status.textContent = '无法读取备份文件'; }
};
$('btn-saves').onclick = () => { $('slot-status').textContent = ''; renderSlots(); $('menu').style.display = 'none'; $('saveSlots').style.display = 'flex'; };
$('btn-slots-back').onclick = () => { $('saveSlots').style.display = 'none'; $('menu').style.display = 'flex'; updateMenuButtons(); };
$('btn-continue').onclick = () => startSlot(saveMgr.lastSlot);
$('btn-garage').onclick = () => { garageReturn = null; openCarSelect('shop'); };
$('btn-pause-garage').onclick = () => { garageReturn = 'pause'; openCarSelect('shop'); };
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
const cameraLabels = ['远追尾', '近追尾', '引擎盖', '驾驶舱'];
let cameraMode = 0;
let rearBlend = 0;
let bank = 0;
let camLead = 0;
let camPitchCue = 0;
let shutter = 0;
const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
let cockpit;
const drivingView = () => !showroom && $('bigMap').style.display === 'none' &&
  (game.state === 'running' || game.state === 'countdown');
function cycleCamera() {
  if (!drivingView()) return;
  cameraMode = (cameraMode + 1) % cameraLabels.length;
  const label = cameraLabels[cameraMode];
  $('btn-camera').setAttribute('aria-label', `视角：${label}，点击切换`);
  game.toast(label, 700);
}
function recoverToRoad() {
  if (showroom || $('bigMap').style.display !== 'none') return;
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
  if (showroom) {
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

// ---- 主循环 ----
const photo = createPhoto({ camera, scene, renderer, composer, game, player, motionPreference,
  prepare() { adaptive.setSuspended(true); cockpit?.hide(); camera.near = EXTERIOR_NEAR; player.group.visible = true; },
  restore() { adaptive.setSuspended(false); },
  render() {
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
  const frameMs = elapsed * 1000;
  adaptive.recordFrame(frameMs, !showroom && !document.hidden && game.state === 'running');
  const dt = Math.min(elapsed, 0.05);
  pollInput(); // 每帧轮询输入：AUTO 油门/陀螺仪不依赖事件即可生效
  const shake = game.update(dt, input);
  updateCamera(dt, shake);
  weather.update(dt, camera.position); // 天气：天穹/光照/雾/雨粒子/湿滑
  syncNight();
  player.wet = weather.wet;            // 雨天抓地下降（car.js 读取）
  player.snow = weather.snow;          // 雪天抓地再降（car.js gripWet 折算）
  player.updateFinish(showroom ? 0 : weather.wet * (1 - weather.snow));
  setRoadWet(weather.wet);             // Visual response depends on road material.
  setRoadSnow(weather.snow);           // 路面/地表积雪覆着
  const highFx = adaptive.highEffects();
  composer.lens.set(showroom ? -1 : shutter, weather.night, weather.wet, highFx ? 1 : 0);
  if (!showroom) {
    const glow = weather.night * (1 + .55 * weather.wet);
    composer.bloom.strength = highFx ? .18 + .115 * glow : .10 + .075 * glow;
  }
  renderer.toneMappingExposure = updateOutdoorLight(dt, weather, camera, showroom, rain.v);
  volumetrics.update(weather, camera, showroom, !isMobile || quality);
  rain.windshield(drivingView() && camera.near !== EXTERIOR_NEAR);
  if (showroom) {
    pedestrians.update(0, camera.position, true);
    // 展厅：固定 RoomEnvironment 室内反射（车漆不反户外天空），渲染车库场景
    if (composer.enabled) composer.render();
    else renderer.render(showroomScene, camera);
  } else {
    dust.update(dt);
    smoke.update(dt);
    spray.update(dt);
    scenery.update(dt); // 风机叶片等场景动画
    pedestrians.update(dt, camera.position, false);
    if (reflect) reflect(weather.wet, quality && game.state !== 'menu' && camera.near === EXTERIOR_NEAR);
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
  frameShowroom();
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