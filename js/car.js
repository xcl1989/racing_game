// car.js — 车辆：Ferrari GLB 真车模（Draco）+ 街机物理 + AI 跟车
// 加载失败时自动回退到程序化拼装车；玩家车按 spec 差异化物理
import { replaceDecal } from './decals.js';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { HALF_WIDTH } from './track.js';
import { driveForces } from './drivetrain.js';
import { buildCarModel } from './cars.js';
import { angleDelta, cornering, damp, steerInput, stepChassis, turnAssist } from './steering.js';

// ---- GLB 模板加载（一次加载，多车克隆）----
let _loader = null;
function getLoader() {
  if (!_loader) {
    _loader = new GLTFLoader();
    const draco = new DRACOLoader();
    draco.setDecoderPath('models/draco/'); // 本地解码器，避免 CDN WASM 加载卡死
    _loader.setDRACOLoader(draco);
  }
  return _loader;
}

// v2.16 轮名分词统一入口：先按驼峰边界插空格，再按"非字母"切分。
// 背景：轮组收集靠 token 精确比较（防 'trim'→'rim'、'steering_wheel'→'wheel' 误伤），
// 但新车型命名是驼峰/数字前缀 —— 概念车 'WheelFrontLRim' 会被切成整串 'wheelfrontlrim'、
// SU7/G63 的父节点 '3DWheel Front L' 会切出 'dwheel'，与 'wheel'/'rim' 比较永不为真，
// 轮子整组漏收集（轮子不滚、卡钳不动，外观像"轮子是贴图"）。
// 规则：①([A-Z])([A-Z][a-z]) → 拆缩写+词（3DWheel→3D Wheel）②([a-z0-9])([A-Z]) → 拆驼峰。
// 全小写旧名（ferrari/tesla/porsche）分词结果不变，无回归风险。
function splitTokens(s) {
  return (s || '')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z]+/);
}

// 归一化：车长 4.3m、最长轴对齐 Z、原点落在车底中心
// opts.flip=true 表示原模型车头朝 -Z（ferrari），需绕 Y 转 180°；车头朝 +Z 的模型（tesla）传 false
// opts.skipBounds：mesh 名单 —— 排除出包围盒计算（隐藏反壳会把边界撑大，导致缩放/居中失真）
export async function loadCarTemplate(url = 'models/ferrari.glb', onProgress = null, opts = {}) {
  const resolved = new URL(url, document.baseURI);
  const controller = new AbortController();
  const { signal } = controller;
  let lastTick = performance.now();
  const deadline = setTimeout(() => controller.abort(new Error('GLB 总超时')), 60000);
  const guard = setInterval(() => {
    if (performance.now() - lastTick >= 12000) controller.abort(new Error('GLB 加载停滞'));
  }, 500);
  try {
    let data;
    for (let n = 0; ; n++) {
      try {
        const response = await fetch(resolved, { signal });
        if (!response.ok) {
          response.body?.cancel().catch(() => {});
          throw new Error(`HTTP ${response.status}`);
        }
        const reader = response.body.getReader();
        const chunks = [];
        const total = Number(response.headers.get('Content-Length')) || 0;
        let loaded = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          lastTick = performance.now();
          chunks.push(value);
          loaded += value.byteLength;
          onProgress?.({ loaded, total });
        }
        data = new Uint8Array(loaded);
        let offset = 0;
        for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.byteLength; }
        break;
      } catch (err) {
        if (signal.aborted || n === 2) throw err;
        await new Promise((resolve) => setTimeout(resolve, 400));
      }
    }
    lastTick = performance.now();
    // Downloads are abortable; a slow Draco worker may still finish after the deadline.
    signal.throwIfAborted();
    const decoding = getLoader().parseAsync(data.buffer, new URL('.', resolved).href);
    const gltf = await new Promise((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      decoding.then((result) => {
        if (signal.aborted) disposeLateTemplate(result.scene);
        else resolve(result);
      }, reject).catch(reject).finally(() => signal.removeEventListener('abort', abort));
    });
    return normalizeCarTemplate(gltf, opts);
  } finally {
    clearInterval(guard);
    clearTimeout(deadline);
  }
}

function disposeLateTemplate(scene) {
  const resources = new Set();
  scene.traverse((node) => {
    if (!node.isMesh) return;
    resources.add(node.geometry);
    for (const mat of Array.isArray(node.material) ? node.material : [node.material]) {
      resources.add(mat);
      for (const value of Object.values(mat)) if (value?.isTexture) resources.add(value);
    }
  });
  for (const resource of resources) resource.dispose();
}

function normalizeCarTemplate(gltf, opts) {
  const flip = opts.flip !== false;
  const skipBounds = new Set(opts.skipBounds || []);
  const root = gltf.scene;
  root.updateMatrixWorld(true);
  // 简化模型可能缺法线（减面管线丢弃 NORMAL）：重算平滑法线
  root.traverse((o) => {
    if (o.isMesh && !o.geometry.attributes.normal) o.geometry.computeVertexNormals();
  });
  // 排除名单：临时隐藏再算包围盒
  const hidden = [];
  if (skipBounds.size) root.traverse((o) => {
    if (o.isMesh && skipBounds.has(o.name)) { o.visible = false; hidden.push(o); }
  });
  const box = new THREE.Box3().setFromObject(root);
  hidden.forEach((o) => { o.visible = true; });
  const size = box.getSize(new THREE.Vector3());
  const scale = 4.3 / Math.max(size.x, size.z);
  root.scale.setScalar(scale);
  root.updateMatrixWorld(true);
  if (size.x > size.z) root.rotation.y = Math.PI / 2; // 车长转到 Z 轴
  if (flip) root.rotation.y += Math.PI; // 模型车头朝 -Z，翻转到 +Z 与前进方向一致
  root.updateMatrixWorld(true);
  const box2 = new THREE.Box3().setFromObject(root);
  const center = box2.getCenter(new THREE.Vector3());
  const holder = new THREE.Group();
  root.position.set(-center.x, -box2.min.y, -center.z);
  holder.add(root);
  // 轮子烘焙到车体空间：轮 mesh 的父节点可能带旋转/平移（gltf-transform 管线
  // 重排变换的残留），rotation.x 绕"父旋转后的歪轴"滚 → 轮子横过来/左右转。
  // 把顶点用完整世界矩阵烘平、mesh 清空自身变换后挂到 holder 直下 ——
  // 从此轮 mesh 的 X/Y/Z 轴 = 车体轴：rotation.x 绕车宽轴滚、rotation.y 转向。
  // 顺带完成轮心迁移：几何原点落在轮心上（顶点绝对坐标的模型 rotation.x 会
  // 绕车底原点转、轮子甩出）；ferrari 等原点已在轮心的模型烘焙后不变，无损。
  // ⚠️ 同一轮的所有部件（轮毂/轮胎/刹车盘）必须共用同一个轮心 —— 各自用包围盒
  // 中心会绕不同轴转，行驶中轮子部件"里外错动"。轮心取该轮组所有件的联合包围盒中心
  // （若组内有橡胶轮胎件，则以轮胎中心为准：轮胎是几何对称主体，最可靠）。
  holder.updateMatrixWorld(true);
  {
    const V3 = THREE.Vector3;
    const wheelMeshes = [];
    // v2.13.1 与 createCarFromTemplate 同规：token 精确匹配 + steering 一律排除。
    // 旧裸 includes 命中 'steering_wheel' 父节点 → 方向盘内饰件（yellow_trim 等）
    // 被烘平改名收进轮组，z 靠前挤进前二 → 右前轮丢转向
    const tok = splitTokens; // 驼峰感知（v2.16，见 splitTokens 注释）
    const isW = (s) => tok(s).some((t) => t === 'wheel' || t === 'rim' || t === 'tyre' || t === 'tire');
    const extraRe = opts.wheelCollect || null; // v2.16.1 收集级覆盖：tesla_m3 的 wheels_/hub_ 复数命名 token 匹配不上
    root.traverse((o) => {
      if (!o.isMesh || !o.geometry) return;
      const n = o.name || '';
      const pn = (o.parent && o.parent.name) || '';
      if ((n + ' ' + pn).toLowerCase().includes('steering')) return;
      // v2.20 排除踏板/侧 sill 饰条（YU7 'carWheelLogoBase_ScuffPlate' 命中 wheel token
      // 但位于车体中部，收进来会自转）
      if (/scuff|sill/i.test(n + ' ' + pn)) return;
      // v2.20 排除高位件（尾门备胎 y≈0.96，实车轮件几何中心 y≤0.75；判据用归一化后的
      // 模板空间 bbox 中心 y>0.85 —— 概念车轮顶件 ~0.75 安全，尾门备胎必被排除）
      if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
      const cy = o.geometry.boundingBox.getCenter(new V3()).applyMatrix4(o.matrixWorld).y;
      if (cy > 0.85) return;
      if (isW(n) || isW(pn) || (extraRe && extraRe.test(n + ' ' + pn))) wheelMeshes.push(o);
    });
    // 按世界位置分组（同轮部件中心相距 <0.35m）
    const _gc = new V3();
    const groups = [];
    for (const m of wheelMeshes) {
      if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
      const c = m.geometry.boundingBox.getCenter(new V3()).applyMatrix4(m.matrixWorld);
      const g = groups.find((grp) => grp.box.getCenter(_gc).distanceTo(c) < 0.35);
      if (g) { g.meshes.push(m); g.box.union(m.geometry.boundingBox.clone().applyMatrix4(m.matrixWorld)); }
      else groups.push({ meshes: [m], box: m.geometry.boundingBox.clone().applyMatrix4(m.matrixWorld) });
    }
    // v2.16 二次合并同轮：G63 这类模型把轮辋拆成十几个辐条小件（每件 24 顶点），
    // 单件 bbox 中心互距可达 0.4m，首轮 0.35m 聚类仍把"一轮"拆成多组 →
    // 游戏端视作多个轮子：转向/滚动错乱、卡钳跟转。轮径 ≈0.8m、轮间最小距 ≥1.2m，
    // 故组中心相距 <0.6m 一律判同一轮（合并 bbox 后继续参与后续合并）。
    for (let i = 0; i < groups.length; i++) {
      for (let j = i + 1; j < groups.length; j++) {
        if (groups[i].box.getCenter(_gc).distanceTo(groups[j].box.getCenter(new V3())) < 0.6) {
          for (const m of groups[j].meshes) groups[i].meshes.push(m);
          groups[i].box.union(groups[j].box);
          groups.splice(j, 1);
          j--;
        }
      }
    }
    for (const g of groups) {
      // 轮心：优先橡胶轮胎件中心（对称主体），否则联合包围盒中心
      let hub = null;
      for (const m of g.meshes) {
        const mn = (Array.isArray(m.material) ? m.material[0]?.name : m.material?.name || '').toLowerCase();
        if (mn.includes('rubber') || mn.includes('tyre') || mn.includes('tire') || (m.name || '').toLowerCase().includes('tire')) {
          hub = m.geometry.boundingBox.getCenter(new V3()).applyMatrix4(m.matrixWorld);
          break;
        }
      }
      if (!hub) hub = g.box.getCenter(new V3());
      for (const m of g.meshes) {
        // 顶点烘平到 holder 空间（吸收父链全部变换）+ 平移轮心到原点
        m.geometry.applyMatrix4(m.matrixWorld);
        m.geometry.translate(-hub.x, -hub.y, -hub.z);
        // mesh 挂 holder 直下：position = 轮心（顶点已以轮心为原点），旋转清零
        m.position.copy(hub);
        m.quaternion.set(0, 0, 0, 1);
        m.scale.set(1, 1, 1);
        m.rotation.order = 'YXZ'; // 转向(y)外层、滚动(x)内层，避免 Euler XYZ 交叉带歪轮轴
        // 摘出原层级后原父名（rim1_19/tyre1_23 等）丢失 —— 把轮词补进 mesh 名，
        // 保证 createCarFromTemplate 的轮子收集仍能命中
        if (!/[ _](wheel|rim|tyre|tire)([^a-z]|$)/i.test(m.name)) m.name += '_wheel';
        holder.add(m);            // 直接挂接（不用 attach——attach 会"保持世界变换"
                                  // 把原父节点的旋转补写回 mesh 造成双重变换歪轴）
      }
    }
  }
  holder.updateMatrixWorld(true);
  return holder;
}

// 克隆模板并按名字换材质（车身漆/玻璃/轮毂）
// Traffic uses the existing lightweight shared look; detailed materials are for the player.
const trafficGlass = new THREE.MeshPhysicalMaterial({
  color: 0x18273a, metalness: 0.1, roughness: 0.05,
  transparent: true, opacity: 0.85, envMapIntensity: 2.4,
});
const trafficRim = new THREE.MeshStandardMaterial({ color: 0xd6d9dd, metalness: 1, roughness: .22 });
// Match audited GLB material names, not broad mesh names (which include lamps,
// interior trim and carbon pieces on several models).
const PARTS = {
  ferrari: { paint: /^(body_color|_0098_dodgerblue)$/, glass: /^glass_gray$/, rubber: /^tires$/, trim: /^plastic_gray$/ },
  tesla: { paint: /^car_paint$/, glass: /^windows$/, rubber: /^tyre$/, rim: /^material(?:\.001)?$/ },
  porsche: { paint: /^paint$/, glass: /^window$/, rubber: /^rubber$/ },
  su7: { paint: /^untitledmat_carpaint_su7_base1$/, glass: /^untitledmat_glass_231$/, rim: /^untitledmat_tire_hub_127$/, trim: /^untitledmat_carpaint_base_black1$/ },
  g63: { paint: /^mmat_carpaint_010$/, glass: /^mmat_glass1$/, rim: /^mmat_tire_hub1$/ },
  concept: { paint: /^paint 1 (carmine|pearl|graphite)$/, accent: /^paint 2 (carmine|pearl|graphite)$/, glass: /^glass$/, rubber: /^tire(side|tread)$/, rim: /^rim[12]$/ },
  m4: { paint: /^meshesbody151mtl$/, glass: /^mesheswindows1mtl$/, rim: /^meshesm8rim(001)?1mtl$/ },
  m2g87: { paint: /2023paint_material1$/, glass: /window_material1$/ },
  jeep392: { paint: /^jmi_1355060001_004$/, glass: /^glass$/, lens: /^(red_glass|orange_glass)$/, rim: /^jmi_rim_002$/, rubber: /^jmi_plastic1$/ },
  yu7: { paint: /^carpaint$/, glass: /^windows$/, lens: /^(d_glass|light_glass)$/, rubber: /^tyre_3$/, rim: /^(yu7rim_c1|rim_c2)$/, trim: /^(plastic_sh|black_mat|dark_gray_map)$/ },
  su7ultra: { paint: /^carpaint$/, glass: /^(windows|roof_glass)$/, lens: /^d_glass$/, rubber: /^tire$/, rim: /^(rim_1|color_rim)$/, trim: /^matte_black$/ },
};
const PAINT = { metalness: .12, roughness: .36, clearcoat: .76, clearcoatRoughness: .17, envMapIntensity: 1.12, specularIntensity: .86 };
const PAINT_FINISH = {
  ferrari: { metalness: .09, roughness: .42, clearcoat: .68, clearcoatRoughness: .21, envMapIntensity: 1.02 },
  tesla: { roughness: .38, clearcoatRoughness: .19 },
  porsche: { metalness: .07, roughness: .34, clearcoatRoughness: .15 },
  g63: { roughness: .43, clearcoat: .58, clearcoatRoughness: .22 },
  concept: { metalness: .24, roughness: .31, clearcoatRoughness: .14 },
  jeep392: { metalness: .06, roughness: .47, clearcoat: .46, clearcoatRoughness: .27 },
  yu7: { metalness: .09, roughness: .39, clearcoatRoughness: .19 },
  su7ultra: { metalness: .10, roughness: .35, clearcoatRoughness: .15 },
};

function tuneCarPart(source, role, paintColor, modelId) {
  let mat;
  if ((role === 'paint' || role === 'accent' || role === 'glass') && !source.isMeshPhysicalMaterial) {
    mat = new THREE.MeshPhysicalMaterial();
    THREE.MeshStandardMaterial.prototype.copy.call(mat, source);
    mat.defines = { STANDARD: '', PHYSICAL: '' };
  } else {
    mat = source.clone();
  }
  if (role === 'paint' || role === 'accent') {
    // Textured paint may already encode the factory color and graphics (SU7 Ultra).
    if (role === 'paint' && !mat.map) mat.color.copy(paintColor);
    Object.assign(mat, PAINT, PAINT_FINISH[modelId]);
    if (mat.roughnessMap) mat.roughness = Math.max(.48, mat.roughness);
    mat.clearcoat = Math.min(1, mat.clearcoat + .13);
    mat.clearcoatRoughness *= .79;
    mat.envMapIntensity *= 1.13;
    mat.userData.dryCoat = mat.clearcoatRoughness;
    mat.userData.dryReflection = mat.envMapIntensity;
  } else if (role === 'glass') {
    if (!mat.map) mat.color.setHex(modelId === 'ferrari' ? 0x27343c : 0x273846);
    Object.assign(mat, { transmission: 0, metalness: 0, roughness: modelId === 'ferrari' ? .22 : .18,
      transparent: true, opacity: modelId === 'ferrari' ? .81 : .79, depthWrite: false, envMapIntensity: 1.28, ior: 1.52 });
    // Preserve face-on cabin visibility; strengthen the reflected sky at grazing angles.
    mat.onBeforeCompile = shader => {
      shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `
        float grazing = 1. - abs(dot(normal, normalize(vViewPosition)));
        diffuseColor.a = mix(diffuseColor.a * .92, .97, smoothstep(.12, .82, grazing));
        #include <opaque_fragment>`);
    };
  } else if (role === 'lens') {
    // Preserve the original tint, decals and emissive channel on lens materials.
    if (mat.transmission > 0) Object.assign(mat, { transmission: 0, transparent: true, opacity: .72, depthWrite: false });
    mat.roughness = Math.max(.22, mat.roughness);
  } else if (role === 'rubber') {
    Object.assign(mat, { metalness: 0, roughness: modelId === 'ferrari' ? .92 : .96, envMapIntensity: .36 });
  } else if (role === 'rim') {
    Object.assign(mat, { metalness: .7, roughness: .34, envMapIntensity: .94 });
  } else {
    Object.assign(mat, { metalness: 0, roughness: .76, envMapIntensity: .59 });
  }
  mat.userData.finishRole = role;
  return mat;
}

export function createCarFromTemplate(template, colorHex, wheelOpts = null) {
  const group = template.clone(true);
  // v2.31 亮度补偿：ACES 色调映射 + 背光/阴影下深色漆会被压得很暗（用户实测 YU7 松岭绿
  // 在实机上发黑 RGB(19,34,15)）。按 HSL 只提明度（色相不变、饱和微增），黑车仍黑。
  const paintColor = new THREE.Color(colorHex);
  {
    const hsl = { h: 0, s: 0, l: 0 };
    paintColor.getHSL(hsl);
    paintColor.setHSL(hsl.h, Math.min(1, hsl.s * 1.05), Math.min(0.9, hsl.l * 1.18 + 0.02));
  }
  const modelId = wheelOpts?.id;
  const parts = Object.hasOwn(PARTS, modelId) ? PARTS[modelId] : null;
  const partMaterials = new Map();
  const isTraffic = wheelOpts?.traffic === true;
  const trafficPaint = isTraffic ? new THREE.MeshPhysicalMaterial({
    color: paintColor, metalness: .15, roughness: .30,
    clearcoat: 1, clearcoatRoughness: .06, envMapIntensity: 1.35,
  }) : null;
  let paint = trafficPaint;
  const tailMaterials = new Set();
  const paintMaterials = new Set();
  const lensCenter = new THREE.Vector3();
  group.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = true;
    if (isTraffic) {
      const n = o.name.toLowerCase();
      const name = (Array.isArray(o.material) ? o.material[0] : o.material)?.name.toLowerCase() ?? '';
      if (n.includes('body') || n === 'blue' || name.includes('paint') || name.includes('body')) o.material = trafficPaint;
      else if (n.includes('glass') || name.includes('window') || name.includes('glass')) o.material = trafficGlass;
      else if (splitTokens(n).includes('rim')) o.material = trafficRim;
      return;
    }
    if (!parts) return;
    const tune = (source) => {
      if (!source?.isMeshStandardMaterial) return source;
      const name = source.name.toLowerCase();
      let role = Object.keys(parts).find((key) => parts[key].test(name));
      if (modelId === 'ferrari' && /^rim(?:_|$)/i.test(o.name) && name === 'metal_gray') role = 'rim';
      if (modelId === 'tesla' && role === 'rim' && !/hub|rim/i.test(o.name)) role = null;
      if (modelId === 'porsche' && name === 'silver' && splitTokens(o.name).includes('rim')) role = 'rim';
      if (modelId === 'su7ultra' && role === 'rim' && /wheelplastic/i.test(o.name)) role = 'trim';
      // The rear ring mesh shares its material with reflectors elsewhere on the car.
      if (modelId === 'ferrari' && o.name === 'brakes' && name === 'taillight_glass') role = 'lens';
      if (!role) return source;
      // Several models reuse the same lens material at both ends. Only clone rear lenses for lights.
      let rearLens = false;
      if (role === 'lens' && wheelOpts?.closeup) {
        if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
        o.geometry.boundingBox.getCenter(lensCenter).applyMatrix4(o.matrixWorld);
        rearLens = lensCenter.z < -1.1 && lensCenter.y > .28;
      }
      const key = source.uuid + ':' + role + (rearLens ? ':rear' : '');
      if (!partMaterials.has(key)) {
        const mat = tuneCarPart(source, role, paintColor, modelId);
        partMaterials.set(key, mat);
        if (role === 'paint') { paint ||= mat; paintMaterials.add(mat); }
        if (rearLens) tailMaterials.add(mat);
      }
      return partMaterials.get(key);
    };
    o.material = Array.isArray(o.material) ? o.material.map(tune) : tune(o.material);
  });
  // 轮子收集（两层结构：wheels = 每轮一组）：
  // 1) 名字 token 精确匹配 wheel/rim/tyre/tire（裸 includes 会误伤 'trim'→'rim'、
  //    'steering_wheel'→'wheel' 方向盘）；名字或父节点名含 steering 的一律排除。
  // 2) ferrari 每轮 7 个部件、tesla 2 个、porsche 4 个 —— 按轮心位置聚成 4 组，
  //    组内 mesh 一起滚动；组按 z 从大到小排（车头 +Z），前 2 组即前轮（转向用）。
  const tokens = splitTokens; // 驼峰感知（v2.16）：WheelFrontLRim 也能命中 wheel/rim
  const isWheelWord = (s) => tokens(s).some((t) => t === 'wheel' || t === 'rim' || t === 'tyre' || t === 'tire');
  const extraRe = (wheelOpts && wheelOpts.wheelCollect) || null; // v2.16.1 收集级覆盖（与 loadCarTemplate opts.wheelCollect 同规）
  const _vv = new THREE.Vector3(); // v2.20 高位件排除复用的临时向量
  // v2.20 归零前移到收集之前：高位件排除需要矩阵最新（否则 car 位置残留会污染 y 判定）
  group.rotation.set(0, 0, 0);
  group.position.set(0, 0, 0);
  group.updateMatrixWorld(true);
  const raw = [];
  group.traverse((o) => {
    if (!o.isMesh) return;
    const n = o.name || '';
    const pn = (o.parent && o.parent.name) || '';
    if ((n + ' ' + pn).toLowerCase().includes('steering')) return;
    // v2.20 同 loadCarTemplate：踏板饰条 + 高位件（尾门备胎）排除
    if (/scuff|sill/i.test(n + ' ' + pn)) return;
    if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
    if (o.geometry.boundingBox.getCenter(_vv).applyMatrix4(o.matrixWorld).y > 0.85) return;
    if (isWheelWord(n) || isWheelWord(pn) || (extraRe && extraRe.test(n + ' ' + pn))) raw.push(o);
  });
  // 聚组成轮：用几何世界中心聚类（m.position 各模型含义不一：ferrari=0、
  // tesla=父系补偿值，直接比较会错误聚组）；同轮部件中心相距 <0.2m
  const _wc = new THREE.Vector3();
  const worldCenter = (m) => {
    if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
    return m.geometry.boundingBox.getCenter(new THREE.Vector3()).applyMatrix4(m.matrixWorld);
  };
  const groups = [];
  for (const m of raw) {
    const c = worldCenter(m);
    const g = groups.find((grp) => grp.center.distanceTo(c) < 0.2);
    if (g) { g.meshes.push(m); }
    else groups.push({ meshes: [m], center: c });
  }
  // 组中心 = 组内所有件 bbox 中心的均值（首件可能是卡钳，单件中心会把 hub 带偏）
  // v2.16 二次合并同轮（与 loadCarTemplate 同规）：辐条式轮辋的单件中心互相分散，
  // 0.2m 一次聚类会拆成多组 → 组数变 36、转向/滚动分配全错。轮距 ≥1.2m，0.6m 安全。
  for (let i = 0; i < groups.length; i++) {
    for (let j = i + 1; j < groups.length; j++) {
      if (groups[i].center.distanceTo(groups[j].center) < 0.6) {
        groups[i].meshes.push(...groups[j].meshes);
        groups.splice(j, 1);
        j--;
      }
    }
  }
  for (const g of groups) {
    const s = new THREE.Vector3();
    for (const m of g.meshes) s.add(worldCenter(m));
    g.center = s.multiplyScalar(1 / g.meshes.length);
  }
  groups.sort((a, b) => b.center.z - a.center.z);
  for (const g of groups) for (const m of g.meshes) m.userData._centroid = null; // 质心缓存失效
  // 组内分类：滚动件 vs 卡钳类静件。真车刹车卡钳固定于悬挂不随轮转 —— 模型把卡钳
  // 做进轮子组件时，跟着转会在轮子里大幅摆动（用户观感"轮子左右转"）。
  // 判据：顶点均值（质心，弧形件 bbox 中心会被离群顶点拉回轮心附近）：
  //   轴向（车体系 X，轮轴）偏 >0.06m（porsche 卡钳抱在盘侧面）或
  //   轮面内偏 >0.1m（ferrari 卡钳在轮缘上方）→ 静件；名字含 brake/caliper 直接判定。
  const wheels = groups.map((g, i) => {
    const rolling = [], statics = [];
    const centroid = (m) => {
      if (m.userData._centroid) return m.userData._centroid;
      const pos = m.geometry.attributes.position;
      const v = new THREE.Vector3();
      for (let k = 0; k < pos.count; k++) v.add(new THREE.Vector3(pos.getX(k), pos.getY(k), pos.getZ(k)));
      v.multiplyScalar(1 / Math.max(1, pos.count));
      v.applyMatrix4(m.matrixWorld);
      m.userData._centroid = v;
      return v;
    };
    // hub 初值用面内（y,z）中位数：离群件（内衬/卡钳）拉偏均值会让后续判定全部失准。
    // ⚠️ 单轮判定不迭代——旧版两轮迭代用"滚动件质心均值"重算 hub，质心被辐条顶点分布
    // 拉偏 1-3cm 后，第 2 轮会把第 1 轮已剔的内衬重新判回滚动件（自我回滚），形同虚设
    {
      const ys = g.meshes.map((m) => worldCenter(m).y).sort((a, b) => a - b);
      const zs = g.meshes.map((m) => worldCenter(m).z).sort((a, b) => a - b);
      const xs = g.meshes.map((m) => worldCenter(m).x).sort((a, b) => a - b);
      const mid = (a) => a[(a.length - 1) >> 1];
      var hub = new THREE.Vector3(mid(xs), mid(ys), mid(zs));
    }
    for (const m of g.meshes) {
      const n = (m.name || '').toLowerCase();
      const mn = (Array.isArray(m.material) ? m.material[0]?.name : m.material?.name || '').toLowerCase();
      const toks = tokens(n);
      const pnToks = tokens((m.parent && m.parent.name) || '');
      const isStaticName = n.includes('brake') || n.includes('caliper') || mn.includes('caliper');
      const isRollName = toks.some((t) => t === 'wheel' || t === 'tire' || t === 'tyre' || t === 'rim') ||
        pnToks.some((t) => t === 'wheel' || t === 'rim');
      if (isStaticName) { statics.push(m); continue; }
      // v2.16 车型声明式覆盖（spec.wheelRoll）：有的模型把轮辋拆成大量偏心小件 ——
      // G63 每个轮辋是 14 个 polySurface 辐条/圈片（bbox 中心离轴 0.19~0.33m），概念车轮辋
      // 分 Rim1/Rim2 两个半壳且前左右判反了。这类件在几何上与"轮拱内衬"（911 的 silver 环、
      // bbOff 0.041、必须保持静件）无法安全区分，所以不加通用阈值（会回退 v2.13.2 修复），
      // 改由车型 spec 用正则显式声明"这些件是轮辋，强制滚动"。匹配对象=网格名+材质名。
      if (wheelOpts && wheelOpts.wheelRoll && wheelOpts.wheelRoll.test(n + ' ' + mn)) {
        rolling.push(m);
        continue;
      }
      // v2.13.2 面内偏心优先于命名强制滚动：绕轮轴转的件必须中心落在轮轴线上（面内 y,z≈0），
      // 否则滚动时画圈（911 轮拱内衬 wheel_fr/_fl 名含 wheel 但面内偏 3.5cm，转起来整车前轮"里外晃"）。
      // 判定量用 bbox 中心（弧形件的质心会被离群顶点拉回轮心，bbox 中心才反映几何真实位置）；
      // ferrari 轮胎质心建模偏 0.1 但 bbox 中心在轮轴 → 不误剔
      const wb = worldCenter(m);
      const offPlane = Math.hypot(wb.y - hub.y, wb.z - hub.z);
      if (offPlane > 0.03) { statics.push(m); continue; }
      if (isRollName) { rolling.push(m); continue; }
      const offAxial = Math.abs(wb.x - hub.x);
      if (offAxial > 0.06) statics.push(m);
      else rolling.push(m);
    }
    return { meshes: rolling, static: statics, steer: i < 2 };
  });
  const contact = addContactShadow(group, wheelOpts?.closeup ? groups : null);
  const brakeLights = Array.from(tailMaterials, (mat) => ({
    mat, baseEmissive: mat.emissive.clone(), baseIntensity: mat.emissiveIntensity,
  }));
  return { group, wheels, paint, paintMaterials: [...paintMaterials], brakeLights, dispose() {
    contact.geometry.dispose();
    if (contact.material.map !== _shadowTex) contact.material.map.dispose();
    contact.material.dispose();
    trafficPaint?.dispose();
    for (const mat of partMaterials.values()) mat.dispose();
  } };
}

// 假接触阴影（接地感）：径向渐变软阴影，避免生硬矩形边缘
const _shadowTex = (() => {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const x = c.getContext('2d');
  const g = x.createRadialGradient(64, 64, 4, 64, 64, 64);
  g.addColorStop(0, 'rgba(0,0,0,0.62)');
  g.addColorStop(0.55, 'rgba(0,0,0,0.3)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  x.fillStyle = g;
  x.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
})();

function addContactShadow(group, wheelGroups) {
  let width = 2.7, length = 5.2, x = 0, z = 0;
  if (wheelGroups?.length === 4) {
    const box = new THREE.Box3().setFromPoints(wheelGroups.map(({ center }) => center));
    width = THREE.MathUtils.clamp(box.max.x - box.min.x + 0.8, 1.85, 2.8);
    length = THREE.MathUtils.clamp(box.max.z - box.min.z + 1.35, 3.3, 4.8);
    x = (box.min.x + box.max.x) / 2;
    z = (box.min.z + box.max.z) / 2;
  }
  let map = _shadowTex;
  if (wheelGroups?.length === 4) {
    // One baked footprint for chassis and tyres, with no additional transparent planes.
    const canvas = document.createElement('canvas');
    canvas.width = 128; canvas.height = 256;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(_shadowTex.image, 0, 0, 128, 256);
    ctx.drawImage(_shadowTex.image, 4, 26, 120, 204);
    for (const { center } of wheelGroups) {
      const u = .5 + (center.x - x) / width, v = .5 + (center.z - z) / length;
      ctx.drawImage(_shadowTex.image, u * 128 - 18, v * 256 - 29, 36, 58);
      ctx.drawImage(_shadowTex.image, u * 128 - 10, v * 256 - 15, 20, 30);
    }
    map = new THREE.CanvasTexture(canvas);
  }
  const ao = new THREE.Mesh(
    new THREE.PlaneGeometry(width, length),
    new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false })
  );
  ao.name = map === _shadowTex ? 'body-contact' : 'wheel-contact';
  ao.rotation.x = -Math.PI / 2;
  ao.position.set(x, 0.045, z);
  ao.renderOrder = 1;
  group.add(ao);
  return ao;
}
// ---- 程序化兜底车（GLB 加载失败时用）：由 cars.js 轮廓车工厂提供 ----

const BRAKE_RED = new THREE.Color(0xff2a1a);
const REVERSE_WHITE = new THREE.Color(0xdfe8ff);

function buildPlayerModel(spec, template) {
  const built = template ? createCarFromTemplate(template, spec.color, { ...spec, closeup: true }) : buildCarModel(spec);
  if (built.brakeLights?.length) return built;
  const brakeLights = [];
  const geo = new THREE.PlaneGeometry(.22, .08);
  const mat = new THREE.MeshBasicMaterial({ color: BRAKE_RED, transparent: true, opacity: 0, depthWrite: false });
  const { group } = built;
  group.updateMatrixWorld(true);
  const probe = new THREE.Raycaster(undefined, new THREE.Vector3(0, 0, 1), 0, 3);
  const panels = [];
  for (const x of [-.62, .62]) {
    let y = .72;
    probe.ray.origin.set(x, y, -3.25);
    let hit = probe.intersectObject(group)[0];
    if (!hit) {
      y = .57; // Low sports cars can taper below the nominal mounting height.
      probe.ray.origin.y = y;
      hit = probe.intersectObject(group)[0];
    }
    const panel = new THREE.Mesh(geo, mat);
    panel.position.set(x, y, hit ? hit.point.z - .05 : -2.05);
    panel.rotation.y = Math.PI;
    panel.visible = false;
    panels.push(panel);
  }
  group.add(...panels);
  brakeLights.push({ mat, panels });
  return { ...built, brakeLights, dispose() { built.dispose?.(); geo.dispose(); mat.dispose(); } };
}

// ---- 玩家车：街机物理（参数来自 spec：极速/加速/刹车/操控）----
export class PlayerCar {
  constructor(spec, template = null) {
    const built = buildPlayerModel(spec, template);
    this.group = built.group;
    // 轮子结构归一化（同 AICar：程序化兜底车是裸 Mesh）
    this.wheels = (built.wheels || []).map((w, i) =>
      w && w.meshes ? w : { meshes: [w], steer: i < 2 });
    this.paint = built.paint;
    this.paintMaterials = built.paintMaterials?.length ? built.paintMaterials : [built.paint].filter(Boolean);
    this.finishWet = -1;
    this.factoryPaint = this.paintMaterials.map(({ color }) => color.clone());
    this.brakeLights = built.brakeLights;
    this.brakeLevel = this.reverseLevel = 0;
    this.nightTail = 0;
    this.disposeModel = built.dispose;
    this.spec = spec;
    this.pos = new THREE.Vector3();
    this.yaw = 0;
    this.drive = { accel: 0, turn: 1, align: 1 };
    this.travelYaw = 0;    // v2.30 实际运动方向（滞后于车头 → 侧滑/惯性）
    this.slip = 0;         // v2.30 滑移角 = yaw - travelYaw（rad）
    this.speed = 0;        // m/s，负值=倒车
    this.driftYaw = 0;     // 甩尾视觉偏航
    this.steerSm = 0;      // 平滑后的转向输入
    this.bodyRoll = this.bodyPitch = 0;
    this.bodyRollVel = this.bodyPitchVel = 0;
    this.latGSm = this.accelSm = 0;
    this.yawRate = 0;
    this.throttleSm = 0;   // 平滑后的油门
    this.hint = -1;        // 赛道最近样条提示
    this.offroad = false;
  }

  // 换车：重建车模（保留位置朝向），更新物理 spec
  applySpec(spec, template = null) {
    const built = buildPlayerModel(spec, template);
    if (this.spec.id !== spec.id) this.mudFilm = 0;
    const old = this.group;
    const parent = old.parent; // ⚠️ 先存父引用：remove(old) 会把 old.parent 置 null
    this.group = built.group;
    this.group.position.copy(old.position);
    this.group.rotation.copy(old.rotation);
    this.group.visible = old.visible;
    if (parent) {
      parent.remove(old);
      parent.add(this.group);
    }
    this.wheels = (built.wheels || []).map((w, i) =>
      w && w.meshes ? w : { meshes: [w], steer: i < 2 });
    replaceDecal(old, null);
    this.disposeModel?.();
    this.disposeModel = built.dispose;
    this.paint = built.paint;
    this.paintMaterials = built.paintMaterials?.length ? built.paintMaterials : [built.paint].filter(Boolean);
    this.finishWet = -1;
    this.factoryPaint = this.paintMaterials.map(({ color }) => color.clone());
    this.brakeLights = built.brakeLights;
    this.brakeLevel = this.reverseLevel = 0;
    this.spec = spec;
  }

  setDecal(id) { return !!replaceDecal(this.group, id); }

  setPaint(hex) {
    if (this.spec.id === 'su7ultra' || !this.paintMaterials.length || this.paintMaterials.some(({ map }) => map)) return false;
    this.paintMaterials.forEach(({ color }, i) => hex ? color.set(hex) : color.copy(this.factoryPaint[i]));
    return true;
  }

  updateFinish(wet) {
    if (wet === this.finishWet) return;
    this.finishWet = wet;
    for (const mat of this.paintMaterials) {
      const { dryCoat, dryReflection } = mat.userData;
      if (dryCoat === undefined) continue;
      mat.clearcoatRoughness = dryCoat * (1 - .31 * wet);
      mat.envMapIntensity = dryReflection * (1 + .14 * wet);
    }
  }

  setNightTail(strength) {
    this.nightTail = strength;
    this.updateLights(0, false, false);
  }

  updateLights(dt, brake, reverse) {
    this.brakeLevel = damp(this.brakeLevel, brake ? 1 : 0, dt, 19);
    this.reverseLevel = damp(this.reverseLevel, reverse ? 1 : 0, dt, 24);
    if (this.brakeLevel < .01) this.brakeLevel = 0;
    if (this.reverseLevel < .01) this.reverseLevel = 0;
    const backing = this.reverseLevel > this.brakeLevel;
    const idle = this.nightTail ?? 0;
    const level = backing ? this.reverseLevel : Math.max(idle * 0.34, this.brakeLevel);
    const color = backing ? REVERSE_WHITE : BRAKE_RED;
    for (const { mat, panels, baseEmissive, baseIntensity } of this.brakeLights) {
      if (panels) {
        mat.color.copy(color);
        mat.opacity = level * (backing ? .9 : 1);
        for (const panel of panels) panel.visible = level > 0;
      } else {
        mat.emissive.copy(baseEmissive).lerp(color, level);
        mat.emissiveIntensity = THREE.MathUtils.lerp(baseIntensity, backing ? .9 : 2.35, level);
      }
    }
  }

  reset(pos, yaw) {
    this.pos.copy(pos); this.yaw = yaw; this.speed = 0;
    this.travelYaw = yaw; this.slip = 0;
    this.driftYaw = 0; this.hint = -1;
    this.steerSm = this.throttleSm = this.yawRate = 0;
    this.bodyRoll = this.bodyPitch = 0;
    this.bodyRollVel = this.bodyPitchVel = 0;
    this.latGSm = this.accelSm = 0;
    for (const w of this.wheels) if (w.steer) {
      for (const m of w.meshes) m.rotation.y = 0;
      for (const m of w.static || []) if (/caliper|brake/i.test(m.name)) m.rotation.y = 0;
    }
    this.brakeLevel = this.reverseLevel = 0;
    this.updateLights(0, false, false);
    this.syncMesh();
  }

  // Effective slip used by every grip consumer: the rain film plus a snow term.
  // Snow on ploughed asphalt is treated as ~0.7 of a full wet film so a snow race stays drivable.
  gripWet() {
    return Math.min(1.15, (this.wet || 0) + (this.snow || 0) * 0.7);
  }

  // ctrl: {throttle, brake, steer, handbrake}; groundY: 当前地面高度（桥面 1.2 / 平地 0）
  update(dt, ctrl, track, groundY = 0) {
    const off = track.isOffroad(this.pos, this.hint);
    this.hint = off.hint;
    this.offroad = off.off;
    // ★ 差异化物理：极速/加速/刹车/操控全部来自 spec
    // ★ v2.20 越野分级：spec.offroad（0=纯跑车 → 1=越野王）决定草地/土路掉速；
    //    路面材质由 world.surfaceAt 提供：null(草地/野地) 全额越野、'dirt'(土路) 半额、'pave' 无惩罚
    // ★ 湿滑（weather.js 提供 this.wet 0..1）：雨天刹车变软、转向变钝、极速略降
    // ★ 雪（this.snow 0..1，Backlog §5）：抓地再降一档、刹车更软；折算成同一「有效湿滑」通道，
    //    AI 配速（updateRace）与玩家共用 gripWet()，雪天赛事双方同准则
    const S = this.spec;
    const wet = this.gripWet();
    this.snowF = Math.min(1, (this.snow || 0));
    const orate = S.offroad ?? 0.25;               // 未声明评级的车按普通轿车处理
    const surf = off.off ? 'grass' : (off.surf || 'pave');
    this.surf = surf;
    const surfF = surf === 'grass' ? 1 : (surf === 'dirt' ? 0.45 : 0);
    const topF = 1 - surfF * (0.55 - 0.38 * orate); // 草地：跑车 ×0.45 / 越野王 ×0.83；土路 ×0.75~0.92
    const accF = 1 - surfF * (0.50 - 0.42 * orate); // 草地：跑车 ×0.50 / 越野王 ×0.92
    const MAX = S.topSpeed * topF * (1 - wet * 0.06);

    // ★ 屏幕方向修正：相机从车尾看向 +Z 时水平轴镜像，
    //   yaw 增大会让车往屏幕"左"跑，所以转向取反才符合直觉。
    this.steerSm = steerInput(this.steerSm, ctrl.steer, this.speed, dt);
    this.throttleSm = damp(this.throttleSm, ctrl.throttle, dt, 6);
    const steer = this.steerSm;
    const previousSpeed = this.speed;
    const assist = turnAssist(steer, this.speed, ctrl.handbrake);

    // ================= v2.30 纵向动力量纲重标（手感重做）=================
    // 旧版把 CAR_SPECS 的 accel 26~45 / brake 29~38 直接当 m/s² 消费 = 2.6~4.6g 加速、4.7g 制动
    // （实测 223km/h 刹停只要 41.6m，像撞墙）；旧阻力 0.4·v 在 200km/h 合 2.5g 减速，松油门像踩刹车。
    // 现在 spec 数值继续充当"性能评级"，物理层换算成真实量纲：
    //   加速 ≈ 1.2~1.6g（0-100km/h 约 3s 级）、制动 ≈ 1.5~1.9g（街机宽容 > 真实 1.2g）
    const aAccel = S.accel * 0.40;
    const aBrake = S.brake * 0.50;
    const spdAbs = Math.abs(this.speed);
    const vN = Math.min(1, spdAbs / Math.max(1, MAX));
    const demand = this.throttleSm > .02
      ? aAccel * (1 - .50 * vN * vN) * this.throttleSm * assist.power * accF : 0;
    driveForces(this.drive, S, demand, this.speed, steer, wet, surfF);
    this.speed += this.drive.accel * dt;
    if (ctrl.brake) this.speed -= aBrake * dt * (this.speed > 0 ? 1 : 0.5) * (1 - wet * 0.35) * (1 - this.snowF * 0.12);
    {
      // 风阻 + 滚阻（双项式）：低速几乎不拖、高速自然衰减；越野滚阻额外增加
      const v = Math.abs(this.speed);
      const drag = 0.02 * v + 0.00045 * v * v + surfF * 0.55;
      this.speed -= Math.sign(this.speed) * drag * dt;
    }
    if (assist.slow > 0 && this.speed > 0) this.speed = Math.max(0, this.speed - assist.slow * dt);
    if (ctrl.handbrake) this.speed -= this.speed * 0.9 * dt;   // 手刹减速（仅键盘）
    if (this.offroad && Math.abs(this.speed) > MAX)
      this.speed -= Math.sign(this.speed) * 40 * dt;
    // 极速封顶：铺装上 spec.topSpeed 精确生效；越野冲进来的速度靠阻尼泄掉（模拟陷进草地）
    const CAP = MAX + (this.offroad ? 8 : 0);
    this.speed = Math.max(-8, Math.min(CAP, this.speed));

    const spd = Math.abs(this.speed);
    const turn = cornering(steer, this.speed, S.grip, wet, surfF, ctrl.handbrake);
    this.yawRate = turn.yawRate * this.drive.turn;
    this.yaw += this.yawRate * dt;
    this.travelYaw += damp(0, angleDelta(this.travelYaw, this.yaw), dt, turn.alignRate * this.drive.align);
    this.slip = angleDelta(this.travelYaw, this.yaw);
    const drift = ctrl.handbrake ? Math.min(1, Math.max(0, (spd - 8) / 12)) * steer * .29 : 0;
    this.driftYaw = damp(this.driftYaw, drift + this.slip * .43, dt, 6);

    // P44 chassis dynamics: smoothed load inputs driving a near-critically damped spring-damper
    // scaled by vehicle suspension compliance (visual only; physics still use yaw and position).
    const lateral = THREE.MathUtils.clamp(this.yawRate * this.speed, -24, 24);
    const rawAccel = THREE.MathUtils.clamp((this.speed - previousSpeed) / Math.max(dt, .001), -28, 22);
    this.latGSm = damp(this.latGSm, lateral, dt, 14);
    this.accelSm = damp(this.accelSm, rawAccel, dt, 15);
    const compliance = 0.85 + 0.42 * orate;
    const stiffness = 1.08 - 0.18 * orate;
    const maxRoll = 0.066 * compliance;
    const targetRoll = THREE.MathUtils.clamp(this.latGSm * .0036 * compliance, -maxRoll, maxRoll);
    const targetPitch = THREE.MathUtils.clamp(-this.accelSm * .0030 * compliance, -.042, .058);
    stepChassis(this, targetRoll, targetPitch, dt, stiffness);

    this.pos.x += Math.sin(this.travelYaw) * this.speed * dt;
    this.pos.z += Math.cos(this.travelYaw) * this.speed * dt;
    // 桥面/地面高度平滑过渡
    this.pos.y += (groundY - this.pos.y) * Math.min(1, dt * 8);
    // 世界边界（v2.11 放宽到 2000：北面山体/越野爬坡需要余量）
    const R = 2000;
    if (this.pos.length() > R) { this.pos.setLength(R); this.speed *= 0.5; }

    // ★ 护栏碰撞：仅比赛模式（护栏可见）且贴近路缘过渡带时生效
    this.wallHit = 0;
    {
      const railsOn = track.railGroup && track.railGroup.visible;
      const s = track.samples[this.hint];
      const onStrip = track.distToStrip(this.pos.x, this.pos.z) <= track.strip.width / 2 + 0.6;
      const lat = (this.pos.x - s.pos.x) * s.side.x + (this.pos.z - s.pos.z) * s.side.z;
      const LIMIT = HALF_WIDTH + 1.0;
      const inBand = Math.abs(lat) > LIMIT && Math.abs(lat) < LIMIT + 6;
      if (railsOn && !onStrip && inBand) {
        const push = (Math.abs(lat) - LIMIT) * Math.sign(lat);
        this.pos.addScaledVector(s.side, -push);
        // ★ 剐蹭强度按撞击角加权：垂直撞护栏重罚，平行蹭护栏只轻擦
        const tanA = Math.atan2(s.tan.x, s.tan.z);
        const hitAngle = Math.abs(Math.sin(this.yaw - tanA));
        this.wallHit = Math.min(1, (Math.abs(this.speed) / 30) * hitAngle);
        this.speed *= 1 - 0.25 * hitAngle; // 单帧最多 -25%（垂直时）
      }
    }

    // 车轮滚动 + 前轮转向（wheels 为每轮一组：组内所有部件一起滚/转）
    // 滚动方向：车头 +Z 前进 → 轮角速度沿 +X（ω=v/R>0），rotation.x 必须递增
    // （-= 会让轮顶向车尾、观感倒车——v2.9.1 用户实测确认）
    // v2.13.1 卡钳静件转向跟随：真实卡钳固定在转向节上——随转向转、不随轮滚。
    // 静件只滚不转向会让 911 黄卡钳在打舵时戳出轮辐外（Tesla 无静件从未暴露）
    const spin = this.speed * dt / 0.37;
    for (const w of this.wheels) {
      for (const m of w.meshes) {
        m.rotation.x += spin;
        if (w.steer) m.rotation.y = turn.wheel;
      }
      if (w.steer && w.static) for (const m of w.static) {
        // v2.13.2 只跟随卡钳/刹车件（随转向节）；轮拱内衬等静件贴车身不随转向
        const n = (m.name || '').toLowerCase();
        if (n.includes('caliper') || n.includes('brake')) m.rotation.y = turn.wheel;
      }
    }
    this.syncMesh();
    const braking = ctrl.brake && spd > 20;
    this.updateLights(dt, braking || ctrl.handbrake, this.speed < -.5);
    // v2.30 侧滑响胎：滑移角超过 ~6° 且在中高速 → 轮胎尖叫/胎痕（推头与漂移都有反馈）
    const slipping = Math.abs(this.slip) > 0.10 && spd > 12;
    return {
      dust: (this.offroad || this.surf === 'dirt') && spd > 4,
      drifting: (ctrl.handbrake && spd > 12) || slipping,
      skid: (ctrl.handbrake && spd > 12) || braking || slipping,
      braking, wallHit: this.wallHit,
    };
  }

  syncMesh() {
    this.group.position.copy(this.pos);
    this.group.rotation.y = this.yaw + this.driftYaw;
    this.group.rotation.x = this.bodyPitch;
    this.group.rotation.z = this.bodyRoll;
  }
}

// ---- AI 车：弯速预估、相邻车道超车和交通巡航 ----
// env = 任何有 {curve, length} 的路线（环道 / 高速 / 城市 / 乡道），dir=±1 双向行驶
export class AICar {
  constructor(color, lane, baseSpeed, template = null, route = null, dir = 1, startT = 0) {
    const built = template ? createCarFromTemplate(template, color, { traffic: true }) : buildCarModel({ id: 'ferrari', color });
    this.group = built.group;
    // 轮子结构归一化：真车模是 {meshes,steer} 组，程序化兜底车是裸 Mesh
    // （不归一会让 placeOn/update 的 w.meshes 遍历在无 GLB 环境直接崩帧）
    this.wheels = (built.wheels || []).map((w, i) =>
      w && w.meshes ? w : { meshes: [w], steer: i < 2 });
    this.disposeModel = built.dispose;
    this.color = color;          // 供小地图着色
    this.lane = lane;
    this.baseSpeed = baseSpeed;
    this.speed = 0;              // 当前速度（m/s），真实加速/减速逼近目标
    this.reaction = 0.4 + Math.random() * 0.7; // 起步反应时间（车手差异）
    this.route = route;          // 巡航路线（NPC 车流用），比赛车为 null 走环道
    this.dir = dir;              // 行驶方向：1 正向，-1 逆向
    this.total = 0;
    this.pos = new THREE.Vector3();
    this.yaw = 0;
    this._side = new THREE.Vector3();
    // v2.19：startT 相位（0..1）——车流分散到路线各处，不再全堆在路线起点
    if (route) {
      const start = route.patrolStart ?? 0;
      const end = route.patrolEnd ?? route.length;
      this.total = start + (((startT % 1) + 1) % 1) * (end-start);
      this.placeOn(route, 0);          // 出生即落到路面上
    }
  }

  useTemplate(template) {
    const built = createCarFromTemplate(template, this.color, { traffic: true });
    this.replaceModel(built);
  }

  /** P15：换上已构建好的程序化车（无 GLB 的越野车占位）。 */
  useBuilt(built) {
    this.replaceModel(built);
  }

  replaceModel(built) {
    const old = this.group;
    this.group = built.group;
    this.group.position.copy(old.position);
    this.group.rotation.copy(old.rotation);
    this.group.visible = old.visible;
    old.parent?.add(this.group);
    old.removeFromParent();
    this.disposeModel?.();
    this.disposeModel = built.dispose;
    this.wheels = (built.wheels || []).map((w, i) =>
      w && w.meshes ? w : { meshes: [w], steer: i < 2 });
  }

  resetRace(env, distance, lane, pace) {
    this.total = distance;
    this.lane = this.raceLane = this.targetLane = lane;
    this.speed = 0;
    this.finishTime = null;
    this.reaction = pace.reaction;
    this.racePace = pace;
    this.placeAt(env, this.total, lane);
  }

  updateRace(dt, env, rivals, wet, elapsed, finish) {
    const p = this.racePace;
    if (this.finishTime != null) {
      const room = Math.max(0, (env.closed ? finish + 45 : env.length) - this.total);
      // 完赛滑行也要避开前车：同车道前方 12 m 内有停住/慢车就刹停，避免叠车
      let coast = Math.min(p.speed, Math.sqrt(room * 14));
      for (const rival of rivals) {
        const d = env.closed ? (rival.total - this.total) - Math.round((rival.total - this.total) / env.length) * env.length : rival.total - this.total;
        if (d > 0 && d < 12 && Math.abs(rival.lane - this.lane) < 2.6) coast = Math.min(coast, Math.max(0, rival.speed - 3));
      }
      this.adjustSpeed(coast, p.accel, 20, dt);
      const step = Math.min(room, this.speed * dt);
      this.total += step;
      this.placeAt(env, this.total, this.lane, step / 0.37);
      return;
    }
    if (this.reaction > 0) { this.reaction -= dt; return; }
    const half = Math.max(0, (env.width ?? 14) / 2 - 1.4);
    const gapOf = (rival) => {
      const d = rival.total - this.total;
      return env.closed ? d - Math.round(d / env.length) * env.length : d;
    };
    const free = (lane) => rivals.every(other => {
      const gap = gapOf(other);
      return gap < -8 || gap > 15 || Math.abs(other.lane - lane) >= 2.65;
    });
    let target = Math.min(p.speed, p.limit(this.total, wet));
    const leader = rivals.filter(other => {
      const gap = gapOf(other);
      return gap > 0 && gap < 28 && Math.abs(other.lane - this.lane) < 2.65;
    }).sort((a, b) => gapOf(a) - gapOf(b))[0];
    // Finish the lane change before reconsidering the preferred line.
    if (Math.abs(this.targetLane - this.lane) < 0.08) {
      if (leader && p.speed > leader.speed + 1) {
        const candidate = [this.raceLane, -half, half, 0].find(lane => Math.abs(lane - this.lane) > 1.65 && free(lane));
        if (candidate !== undefined) this.targetLane = candidate;
      } else if (!leader && free(this.raceLane)) this.targetLane = this.raceLane;
    }
    const lateral = Math.max(-1.9 * dt, Math.min(1.9 * dt, this.targetLane - this.lane));
    const nextLane = this.lane + lateral;
    if (rivals.every(other => Math.abs(gapOf(other)) > 5.2 || Math.abs(nextLane - other.lane) >= 2.3 ||
      Math.abs(nextLane - other.lane) > Math.abs(this.lane - other.lane))) this.lane = nextLane;
    for (const rival of rivals) {
      const gap = gapOf(rival);
      if (gap <= 0 || gap > 28 || Math.min(Math.abs(rival.lane - this.lane), Math.abs(rival.lane - this.targetLane)) >= 2.55) continue;
      const stopped = gap < 5.5;
      target = Math.min(target, stopped ? Math.max(0, rival.speed - 2) :
        Math.sqrt(Math.max(0, rival.speed) ** 2 + 12 * Math.max(0, gap - 6 - this.speed * 0.22)));
    }
    const prev = this.total;
    this.adjustSpeed(target, p.accel, 13, dt);
    const step = this.speed * dt;
    this.total = Math.min(finish, this.total + step);
    if (this.total >= finish) this.finishTime = elapsed - dt + dt * (finish - prev) / Math.max(step, 1e-6);
    this.placeAt(env, this.total, this.lane, step / 0.37);
  }

  adjustSpeed(target, accel, decel, dt) {
    this.speed = this.speed < target ? Math.min(target, this.speed + accel * dt) : Math.max(target, this.speed - decel * dt);
  }

  updateTraffic(dt, env) {
    if (this.reaction > 0) { this.reaction -= dt; return; }
    const len = env.length;
    const phase = env.closed ? ((this.total / len) % 1 + 1) % 1 : this.total / len;
    let target = Math.min(this.trafficTarget ?? Infinity, env.speedAt?.(phase, this.baseSpeed) ?? this.baseSpeed);
    // Open-road patrols make a low-speed U-turn short of the connector.
    if (!env.closed && !env.trafficConnector) {
      const radius = Math.abs(this.lane);
      if (this.turn) {
        const oldT = this.turn.t, t = Math.min(1, oldT + dt / 2.4);
        const angle = Math.PI * t;
        this.turn.t = t;
        this.placeAt(env, this.total + this.dir * radius * Math.sin(angle),
          this.lane * this.dir * Math.cos(angle), radius * Math.PI * (t - oldT) / 0.37);
        this.yaw += (this.dir === 1 ? 0 : Math.PI) - Math.sign(this.lane || -1) * angle;
        this.group.rotation.y = this.yaw;
        if (t === 1) { this.dir *= -1; this.turn = null; }
        return;
      }
      const room = (this.dir > 0 ? (env.patrolEnd ?? len) - this.total : this.total - (env.patrolStart ?? 0)) - radius - 1;
      if (room <= 0.35 && this.speed < 1.5) {
        this.speed = 0;
        this.turn = { t: 0 };
        return;
      }
      target = Math.min(target, Math.sqrt(7 * Math.max(0, room - 0.18)));
    }
    // Queue launch smoothness: trailing cars resuming from a stop pause briefly so queues discharge in a wave.
    if (this.speed < 0.25) {
      this._stoppedTime = (this._stoppedTime || 0) + dt;
    } else {
      this._stoppedTime = 0;
      this._launchHold = 0;
    }
    if (this._stoppedTime > 0.35 && target > 1.5 && this._yieldTo >= 0 && !this._launchHold) {
      this._launchHold = 0.22;
    }
    if (this._launchHold > 0) {
      this._launchHold = Math.max(0, this._launchHold - dt);
      target = Math.min(target, 0);
    }
    const accel = this.speed < 3.5 ? 3.6 : 4.6;
    this.adjustSpeed(target, accel, 11.5, dt);
    if (this.routeAdvance) this.routeAdvance(this.speed * dt);
    else {
      this.total += this.speed * dt * this.dir;
      if (!env.closed) this.total = Math.max(0, Math.min(len, this.total));
    }
    this.placeOn(this.route ?? env, this.speed * dt / 0.37);
  }

  placeOn(env, spin = 0) {
    this.placeAt(env, this.total, (this.lane + (env.patrolOffset?.(this.total) ?? 0)) * this.dir, spin, this.dir);
  }

  placeAt(env, distance, lateral, spin = 0, dir = 1) {
    const ratio = distance / env.length;
    const t = env.closed ? ((ratio % 1) + 1) % 1 : Math.max(0, Math.min(1, ratio));
    const pos = env.curve.getPointAt(t);
    const tan = env.curve.getTangentAt(t).setY(0).normalize();
    this._side.set(tan.z, 0, -tan.x);
    this.pos.copy(pos).addScaledVector(this._side, lateral);
    this.yaw = Math.atan2(tan.x * dir, tan.z * dir);
    this.group.position.copy(this.pos);
    this.group.rotation.y = this.yaw;
    for (const w of this.wheels) for (const m of w.meshes) m.rotation.x += spin;
  }
}
