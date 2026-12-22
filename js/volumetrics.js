// volumetrics.js — P37 体积光与薄雾：太阳光束、山谷/湖滨薄雾、车灯体积光
// 与 P25 天空（sky.js）和 P29 云影（outdoor-light.js）共用太阳方向与云密度贴图，
// 不新增纹理或渲染通道，全部标记 skipGBuffer 跳过 GTAO 法线通道，不消耗 Math.random。
import * as THREE from 'three';
import { LAKE, FOOTHILL_LAKE, RIVER } from './world-guide.js';

function mergeBuffers(parts) {
  let verts = 0, idxCount = 0;
  for (const p of parts) { verts += p.pos.length / 3; idxCount += p.idx.length; }
  const pos = new Float32Array(verts * 3);
  const uv = new Float32Array(verts * 2);
  const extras = {};
  for (const key of Object.keys(parts[0])) {
    if (key === 'pos' || key === 'uv' || key === 'idx') continue;
    const stride = parts[0][key].length / (parts[0].pos.length / 3);
    extras[key] = { data: new Float32Array(verts * stride), stride };
  }
  const idx = new Uint16Array(idxCount);
  let vOff = 0, iOff = 0;
  for (const p of parts) {
    const n = p.pos.length / 3;
    pos.set(p.pos, vOff * 3);
    uv.set(p.uv, vOff * 2);
    for (const [key, e] of Object.entries(extras)) e.data.set(p[key], vOff * e.stride);
    for (let k = 0; k < p.idx.length; k++) idx[iOff + k] = p.idx[k] + vOff;
    vOff += n;
    iOff += p.idx.length;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  for (const [key, e] of Object.entries(extras)) {
    geo.setAttribute(key, new THREE.BufferAttribute(e.data, e.stride));
  }
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  return geo;
}

// ---- 1. 太阳光束（世界空间斜向光幕，与 P25 太阳方向和 P29 云缝对齐）----
function buildSunShafts(skyField, mobile) {
  const count = mobile ? 5 : 8;
  // 确定性偏移（相对锚点分布在中景 55..210m，不消耗 Math.random）
  const anchors = [
    [0, 0, 34, 105, 0.12],
    [-64, 38, 38, 118, 0.31],
    [66, -34, 36, 112, 0.53],
    [-42, -74, 40, 122, 0.74],
    [78, 58, 36, 110, 0.22],
    [-96, 14, 42, 126, 0.46],
    [24, 92, 34, 108, 0.68],
    [-18, 56, 32, 102, 0.89],
  ].slice(0, count);

  const parts = [];
  for (const [ax, az, width, height, seed] of anchors) {
    for (let cross = 0; cross < 2; cross++) {
      parts.push({
        pos: new Float32Array([
          -0.5, 0, 0,
           0.5, 0, 0,
          -0.5, 1, 0,
           0.5, 1, 0,
        ]),
        uv: new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]),
        aAnchor: new Float32Array([ax, az, ax, az, ax, az, ax, az]),
        aSpec: new Float32Array([
          width, height, cross, seed,
          width, height, cross, seed,
          width, height, cross, seed,
          width, height, cross, seed,
        ]),
        idx: [0, 1, 2, 1, 3, 2],
      });
    }
  }
  const geo = mergeBuffers(parts);
  const uniforms = {
    density: skyField.density,
    lightDir: skyField.lightDir,
    lightColor: skyField.lightColor,
    conditions: skyField.conditions,
    wind: skyField.wind,
    scale: skyField.scale,
    uOrigin: { value: new THREE.Vector3() },
    uStrength: { value: 0 },
    uFogFar: { value: 2500 },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    vertexShader: `
      attribute vec2 aAnchor;
      attribute vec4 aSpec;
      uniform vec3 uOrigin, lightDir;
      varying vec2 vUv;
      varying vec3 vWorldPos, vPlaneNormal;
      varying float vSeed;
      void main() {
        vUv = uv;
        vSeed = aSpec.w;
        // 保持光柱有一定垂直抬升（高 105~126m），同时沿真实太阳方位倾斜
        vec3 sunSlope = normalize(vec3(lightDir.x * 0.85, max(0.42, lightDir.y + 0.28), lightDir.z * 0.85));
        vec3 rightAxis = normalize(cross(vec3(0.0, 1.0, 0.0), sunSlope));
        vec3 fwdAxis = normalize(cross(sunSlope, rightAxis));
        vec3 sideDir = mix(rightAxis, fwdAxis, aSpec.z);
        vPlaneNormal = mix(fwdAxis, rightAxis, aSpec.z);
        vec3 base = vec3(uOrigin.x + aAnchor.x, uOrigin.y, uOrigin.z + aAnchor.y);
        float spread = 1.0 + position.y * 0.55;
        vec3 worldPos = base + sideDir * (position.x * aSpec.x * spread) + sunSlope * (position.y * aSpec.y);
        vWorldPos = worldPos;
        gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
      }`,
    fragmentShader: `
      uniform sampler2D density;
      uniform vec3 lightDir, lightColor, uOrigin;
      uniform vec4 conditions;
      uniform float wind, scale, uStrength, uFogFar;
      varying vec2 vUv;
      varying vec3 vWorldPos, vPlaneNormal;
      varying float vSeed;
      void main() {
        vec3 toFrag = vWorldPos - cameraPosition;
        float dist = length(toFrag);
        vec3 viewDir = toFrag / max(dist, 0.001);
        // 与 P29 outdoor-light.js 相同的云影投影坐标，光束穿出云缝
        float shift = 0.079 / (max(0.08, lightDir.y) + 0.115);
        vec2 cloudUV = vWorldPos.xz * scale + vec2(wind, 0.0) + lightDir.xz * shift;
        float cloudMass = texture2D(density, cloudUV, 1.5).r;
        float opening = 1.0 - smoothstep(0.45, 0.67, cloudMass + 0.23 * (conditions.z - 1.0));
        // 光束内部细丝明暗变化，避免平板感
        float nA = texture2D(density, vec2(vUv.x * 1.8 + vSeed, vUv.y * 0.22 + wind * 0.5)).r;
        float streak = 0.68 + 0.64 * nA;
        float edgeX = pow(sin(vUv.x * 3.14159265), 2.2);
        float edgeY = smoothstep(0.02, 0.26, vUv.y) * (1.0 - smoothstep(0.70, 1.0, vUv.y));
        // 近车与路面净空：42m 内和贴地 4.5m 以下不叠加，绝不遮挡标线与红绿灯
        float nearClear = smoothstep(42.0, 96.0, dist);
        float heightClear = smoothstep(4.5, 17.5, vWorldPos.y - uOrigin.y);
        float farFade = 1.0 - smoothstep(uFogFar * 0.42, uFogFar * 0.92, dist);
        // Mie 前向散射：逆光朝太阳最明显，侧光柔和，背光消失
        float sunDot = dot(viewDir, lightDir);
        float phase = 0.35 * smoothstep(0.30, 0.94, sunDot) + 0.65 * pow(max(0.0, sunDot), 4.5);
        float grazing = smoothstep(0.06, 0.34, abs(dot(viewDir, vPlaneNormal)));
        float alpha = edgeX * edgeY * (0.45 + 0.55 * opening) * streak * phase * grazing * nearClear * heightClear * farFade * uStrength;
        alpha = clamp(alpha, 0.0, 0.14);
        if (alpha < 0.001) discard;
        vec3 tint = mix(lightColor, vec3(1.0, 0.84, 0.58), 0.34);
        // AdditiveBlending 使用 SRC_ALPHA 混合，输出未预乘颜色避免 alpha 二次衰减
        gl_FragColor = vec4(tint, alpha);
      }`,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'volumetric-sun-shafts';
  mesh.frustumCulled = false;
  mesh.renderOrder = 5;
  mesh.visible = false;
  mesh.userData.skipGBuffer = true;
  return { mesh, uniforms };
}

// ---- 2. 山谷与晨间/湖滨薄雾（平铺雾毯 + 低矮交叉雾幕合批，1 draw call，0 新纹理）----
function buildValleyMist(skyField, world, mobile) {
  // 四个自然低地盆地（避开市区 x∈[800,1300], z∈[80,620]）
  const specs = [
    // 落霞河谷（沿 x=-900 河道与两侧谷地，贴水/低坡漂浮，不遮桥面车道）
    { x: RIVER.x, z: -640, y: 0.5, rx: 220, rz: 260, h: 20, seed: 0.11, weight: 1.0 },
    { x: RIVER.x - 35, z: -240, y: 0.4, rx: 230, rz: 260, h: 22, seed: 0.27, weight: 1.0 },
    { x: RIVER.x + 25, z: 95, y: 0.2, rx: 220, rz: 240, h: 18, seed: 0.43, weight: 0.92 },
    { x: RIVER.x - 25, z: 450, y: 0.5, rx: 225, rz: 260, h: 22, seed: 0.59, weight: 1.0 },
    { x: RIVER.x + 15, z: 800, y: 0.8, rx: 210, rz: 240, h: 20, seed: 0.71, weight: 0.86 },
    { x: RIVER.x + 165, z: 185, y: 0.8, rx: 185, rz: 215, h: 18, seed: 0.84, weight: 0.78 },
    // 镜湖水面与芦苇浅岸（严格留在城西外侧）
    { x: LAKE.x, z: LAKE.z, y: -0.6, rx: 175, rz: 175, h: 15, seed: 0.18, weight: 1.0 },
    { x: LAKE.x - 50, z: LAKE.z - 45, y: -0.4, rx: 165, rz: 160, h: 16, seed: 0.52, weight: 0.82 },
    { x: LAKE.x + 40, z: LAKE.z + 55, y: -0.4, rx: 150, rz: 145, h: 14, seed: 0.66, weight: 0.76 },
    // 山脚湖
    { x: FOOTHILL_LAKE.x, z: FOOTHILL_LAKE.z, y: -0.2, rx: 230, rz: 230, h: 18, seed: 0.34, weight: 1.0 },
    { x: FOOTHILL_LAKE.x + 75, z: FOOTHILL_LAKE.z - 65, y: 0.4, rx: 200, rz: 195, h: 18, seed: 0.78, weight: 0.80 },
    // 纳尔山谷麓低洼带
    { x: 240, z: -960, y: null, lift: 0.5, rx: 195, rz: 185, h: 22, seed: 0.22, weight: 0.88 },
    { x: 560, z: -1020, y: null, lift: 0.5, rx: 185, rz: 175, h: 20, seed: 0.48, weight: 0.84 },
    { x: -120, z: -1100, y: null, lift: 0.5, rx: 215, rz: 200, h: 24, seed: 0.63, weight: 0.90 },
  ];
  const activeSpecs = mobile ? specs.filter((_, i) => i === 1 || i === 2 || i === 3 || i === 6 || i === 7 || i === 9 || i === 11) : specs;
  const basins = [
    { x: RIVER.x, z: 60, r: 950 },
    { x: LAKE.x, z: LAKE.z, r: 220 },
    { x: FOOTHILL_LAKE.x, z: FOOTHILL_LAKE.z, r: 280 },
    { x: 180, z: -1080, r: 540 },
  ];

  const probe = new THREE.Vector3();
  const parts = [];
  for (const s of activeSpecs) {
    let baseY = s.y;
    if (baseY === null) {
      probe.set(s.x, 0, s.z);
      baseY = (world?.heightAt ? world.heightAt(probe) : 0) + (s.lift ?? 0.5);
    }
    // (a) 低空水平雾毯（适合山路俯瞰河谷与镜湖）
    const hy = baseY + 2.2;
    parts.push({
      pos: new Float32Array([
        s.x - s.rx, hy, s.z - s.rz,
        s.x + s.rx, hy, s.z - s.rz,
        s.x - s.rx, hy, s.z + s.rz,
        s.x + s.rx, hy, s.z + s.rz,
      ]),
      uv: new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]),
      aNorm: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
      aMeta: new Float32Array([
        s.seed, s.weight * 0.85, 0,
        s.seed, s.weight * 0.85, 0,
        s.seed, s.weight * 0.85, 0,
        s.seed, s.weight * 0.85, 0,
      ]),
      idx: [0, 2, 1, 1, 2, 3],
    });
    // (b) 交叉低空雾幕（驾驶平视视角下呈现有厚度的河谷/湖面薄雾层）
    const angles = mobile ? [0.25, 1.82] : [0.2, 1.25, 2.3];
    for (let ai = 0; ai < angles.length; ai++) {
      const a = angles[ai] + s.seed * 1.3;
      const ca = Math.cos(a), sa = Math.sin(a);
      const halfSpan = Math.min(s.rx, s.rz) * 0.88;
      const dx = ca * halfSpan, dz = sa * halfSpan;
      const nx = -sa, nz = ca;
      const y0 = baseY - 0.5, y1 = baseY + s.h;
      const sd = s.seed + (ai + 1) * 0.29;
      const w = s.weight * (mobile ? 0.92 : 0.78);
      parts.push({
        pos: new Float32Array([
          s.x - dx, y0, s.z - dz,
          s.x + dx, y0, s.z + dz,
          s.x - dx, y1, s.z - dz,
          s.x + dx, y1, s.z + dz,
        ]),
        uv: new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]),
        aNorm: new Float32Array([nx, 0, nz, nx, 0, nz, nx, 0, nz, nx, 0, nz]),
        aMeta: new Float32Array([sd, w, 1, sd, w, 1, sd, w, 1, sd, w, 1]),
        idx: [0, 1, 2, 1, 3, 2],
      });
    }
  }
  const geo = mergeBuffers(parts);
  const uniforms = {
    density: skyField.density,
    lightDir: skyField.lightDir,
    lightColor: skyField.lightColor,
    haze: skyField.haze,
    horizon: skyField.horizon,
    conditions: skyField.conditions,
    wind: skyField.wind,
    uDensity: { value: 0.24 },
    uFogFar: { value: 2500 },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: THREE.DoubleSide,
    vertexShader: `
      attribute vec3 aNorm;
      attribute vec3 aMeta;
      varying vec2 vUv;
      varying vec3 vWorldPos, vNorm, vMeta;
      void main() {
        vUv = uv;
        vNorm = aNorm;
        vMeta = aMeta;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: `
      uniform sampler2D density;
      uniform vec3 lightDir, lightColor, haze, horizon;
      uniform vec4 conditions;
      uniform float wind, uDensity, uFogFar;
      varying vec2 vUv;
      varying vec3 vWorldPos, vNorm, vMeta;
      void main() {
        vec3 toFrag = vWorldPos - cameraPosition;
        float dist = length(toFrag);
        vec3 viewDir = toFrag / max(dist, 0.001);
        float isCurtain = vMeta.z;
        float shape;
        float angleSoft;
        if (isCurtain > 0.5) {
          float edgeX = pow(sin(vUv.x * 3.14159265), 1.5);
          // 贴近水面/谷底浓，向上平滑消散进空气
          float edgeY = smoothstep(0.0, 0.16, vUv.y) * pow(1.0 - vUv.y, 1.55);
          shape = edgeX * edgeY;
          angleSoft = smoothstep(0.10, 0.48, abs(dot(viewDir, vNorm)));
        } else {
          shape = 1.0 - smoothstep(0.10, 0.50, length(vUv - 0.5));
          angleSoft = 0.28 + 0.72 * smoothstep(0.03, 0.28, abs(viewDir.y));
        }
        if (shape * angleSoft < 0.003) discard;
        // 双尺度缓慢漂移薄雾纹理（复用 sky.density）
        vec2 uvA = vWorldPos.xz * 0.0022 + vec2(wind * 0.42 + vMeta.x, wind * 0.14);
        vec2 uvB = vWorldPos.xz * 0.0052 - vec2(wind * 0.18, wind * 0.28 - vMeta.x * 0.7);
        float wisp = texture2D(density, uvA).r * 0.62 + texture2D(density, uvB).r * 0.38;
        float puff = 0.45 + 0.55 * smoothstep(0.24, 0.76, wisp);
        // 驶近时平滑散开，保证桥面、湖岸标线与护栏清晰可读
        float nearClear = smoothstep(34.0, 108.0, dist);
        float farFade = 1.0 - smoothstep(uFogFar * 0.45, uFogFar * 0.96, dist);
        float alpha = shape * puff * nearClear * farFade * angleSoft * uDensity * vMeta.y;
        alpha = clamp(alpha, 0.0, 0.34);
        if (alpha < 0.002) discard;
        float night = conditions.x, sun = conditions.y;
        float lowSun = 1.0 - smoothstep(0.16, 0.68, lightDir.y);
        float scatter = pow(max(0.0, dot(viewDir, lightDir)), 2.8) * sun * (1.0 - night);
        vec3 baseCol = mix(haze, horizon, 0.45);
        vec3 mistCol = baseCol + lightColor * scatter * (0.42 + 0.78 * lowSun) * 0.85;
        gl_FragColor = vec4(mistCol, alpha);
      }`,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'volumetric-valley-mist';
  mesh.frustumCulled = false;
  mesh.renderOrder = 3;
  mesh.userData.skipGBuffer = true;
  return { mesh, uniforms, basins };
}

// ---- 3. 车灯体积光锥（封闭包围锥 + 局域空间解析射线积分，追尾/侧视/座舱全视角成立）----
export function createHeadlightCones(skyField, mobile = false) {
  const segs = mobile ? 12 : 16;
  const nearR = 0.24, farR = 3.95, len = 28.0, pitch = -0.026;
  const cosP = Math.cos(pitch), sinP = Math.sin(pitch);
  const parts = [];
  for (const side of [-0.72, 0.72]) {
    const ox = side, oy = 0.62, oz = 1.98;
    // 顶点布局：0..(segs) 近环，(segs+1)..(2*segs+1) 远环，最后 2 个为近/远封盖中心
    const ringVerts = (segs + 1) * 2;
    const totalVerts = ringVerts + 2;
    const pos = new Float32Array(totalVerts * 3);
    const uv = new Float32Array(totalVerts * 2);
    const aLamp = new Float32Array(totalVerts * 3);
    const idx = [];
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      for (let ring = 0; ring < 2; ring++) {
        const r = ring === 0 ? nearR : farR;
        const d = ring === 0 ? 0.0 : len;
        const k = i * 2 + ring;
        pos[k * 3] = ox + ca * r;
        pos[k * 3 + 1] = oy + d * sinP + sa * r * cosP;
        pos[k * 3 + 2] = oz + d * cosP - sa * r * sinP;
        uv[k * 2] = i / segs;
        uv[k * 2 + 1] = ring;
        aLamp[k * 3] = ox; aLamp[k * 3 + 1] = oy; aLamp[k * 3 + 2] = oz;
      }
      if (i < segs) {
        const a0 = i * 2, b0 = (i + 1) * 2;
        // 外向绕序，搭配 BackSide 渲染背面作为射线终点
        idx.push(a0, b0, a0 + 1, b0, b0 + 1, a0 + 1);
      }
    }
    const cNear = ringVerts, cFar = ringVerts + 1;
    pos[cNear * 3] = ox; pos[cNear * 3 + 1] = oy; pos[cNear * 3 + 2] = oz;
    uv[cNear * 2] = 0.5; uv[cNear * 2 + 1] = 0;
    aLamp[cNear * 3] = ox; aLamp[cNear * 3 + 1] = oy; aLamp[cNear * 3 + 2] = oz;

    pos[cFar * 3] = ox; pos[cFar * 3 + 1] = oy + len * sinP; pos[cFar * 3 + 2] = oz + len * cosP;
    uv[cFar * 2] = 0.5; uv[cFar * 2 + 1] = 1;
    aLamp[cFar * 3] = ox; aLamp[cFar * 3 + 1] = oy; aLamp[cFar * 3 + 2] = oz;
    for (let i = 0; i < segs; i++) {
      // 外向绕序：近封盖法线朝 -Z，远封盖法线朝 +Z（搭配 BackSide 渲染封闭内壁）
      idx.push(cNear, (i + 1) * 2, i * 2);
      idx.push(cFar, i * 2 + 1, (i + 1) * 2 + 1);
    }
    parts.push({ pos, uv, aLamp, idx });
  }
  const geo = mergeBuffers(parts);
  const uniforms = {
    density: skyField?.density ?? { value: null },
    wind: skyField?.wind ?? { value: 0 },
    uHasDensity: { value: skyField?.density ? 1 : 0 },
    uCamLocal: { value: new THREE.Vector3() },
    uGain: { value: 0 },
    uAir: { value: 0 },
    uCockpit: { value: 0 },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    defines: mobile ? { CONE_STEPS: 3 } : { CONE_STEPS: 5 },
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: THREE.FrontSide,
    blending: THREE.AdditiveBlending,
    vertexShader: `
      attribute vec3 aLamp;
      varying vec3 vLocalPos, vLamp, vWorldPos;
      void main() {
        vLocalPos = position;
        vLamp = aLamp;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: `
      uniform sampler2D density;
      uniform vec3 uCamLocal;
      uniform float wind, uHasDensity, uGain, uAir, uCockpit;
      varying vec3 vLocalPos, vLamp, vWorldPos;
      void main() {
        vec3 ro = uCamLocal;
        vec3 toEntry = vLocalPos - ro;
        float tEntry = length(toEntry);
        vec3 rd = toEntry / max(tEntry, 0.0001);
        vec3 axis = normalize(vec3(0.0, -0.026, 1.0));
        vec3 pEntry = vLocalPos - vLamp;
        float a0 = dot(pEntry, axis);
        float ad = dot(rd, axis);
        float tCap = ad > 0.001 ? (28.0 - a0) / ad : (ad < -0.001 ? (0.08 - a0) / ad : 16.0);
        // 射线在贴近车底地面（y=0.05）处止步，保证地面标线不被过度泛白
        float tGround = rd.y < -0.001 ? max(0.0, (0.05 - vLocalPos.y) / rd.y) : 16.0;
        float span = clamp(min(tCap, tGround), 0.0, 16.0);
        if (span <= 0.05) discard;
        // 中点积分（桌面 5 步 / 手机 3 步），计算视线穿过单侧光锥的真实光学厚度（无硬边）
        float accum = 0.0;
        float stepLen = span / float(CONE_STEPS);
        for (int i = 0; i < CONE_STEPS; i++) {
          float s = (float(i) + 0.5) * stepLen;
          vec3 q = pEntry + rd * s;
          float z = dot(q, axis);
          if (z > 0.08 && z < 28.0) {
            float zn = z / 28.0;
            float rad = mix(0.24, 3.95, zn);
            vec3 perp = q - axis * z;
            float rn = length(perp) / rad;
            if (rn < 1.0) {
              float radial = exp(-rn * rn * 2.35) * (1.0 - rn * rn);
              float along = smoothstep(0.0, 0.06, zn) * pow(1.0 - zn, 1.55);
              float camClear = smoothstep(mix(1.0, 2.2, uCockpit), mix(3.2, 5.5, uCockpit), tEntry + s);
              accum += radial * along * camClear * stepLen;
            }
          }
        }
        if (accum < 0.0005) discard;
        float scatter = 1.0 - exp(-accum * 0.65);
        float grain = 1.0;
        if (uHasDensity > 0.5 && uAir > 0.01) {
          float n = texture2D(density, vWorldPos.xz * 0.045 + vec2(wind * 11.0, -vWorldPos.y * 0.08)).r;
          grain = mix(1.0, 0.78 + 0.44 * n, uAir * 0.65);
        }
        float alpha = clamp(scatter * grain * uGain, 0.0, 0.175);
        if (alpha < 0.001) discard;
        vec3 col = mix(vec3(0.74, 0.86, 1.0), vec3(0.88, 0.94, 1.0), uAir * 0.45);
        // AdditiveBlending 使用 SRC_ALPHA 混合，输出未预乘颜色
        gl_FragColor = vec4(col, alpha);
      }`,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'player-headlight-cones';
  mesh.frustumCulled = false;
  mesh.renderOrder = 4;
  mesh.visible = false;
  mesh.userData.skipGBuffer = true;
  const invMat = new THREE.Matrix4();
  mesh.onBeforeRender = (_r, _s, cam) => {
    invMat.copy(mesh.matrixWorld).invert();
    uniforms.uCamLocal.value.copy(cam.position).applyMatrix4(invMat);
  };
  return { mesh, uniforms };
}

// ---- 组合控制器 ----
export function createVolumetrics(scene, skyField, world, mobile) {
  const shafts = buildSunShafts(skyField, mobile);
  const mist = buildValleyMist(skyField, world, mobile);
  scene.add(shafts.mesh, mist.mesh);

  const viewDir = new THREE.Vector3();
  const groundProbe = new THREE.Vector3();
  let enabled = true;
  let shaftsAllowed = true;
  let mistAllowed = true;

  function update(weather, camera, showroom, allowShafts = true) {
    const fogFar = scene.fog?.far ?? 2500;
    const night = weather.night;
    const sunVis = skyField.conditions.value.y * (1 - night);
    const lowSun = 1 - THREE.MathUtils.smoothstep(weather.direction.y, 0.15, 0.68);
    const fogFactor = THREE.MathUtils.clamp((420 - fogFar) / 260, 0, 1);

    // 1. 太阳光束：仅户外 + 质量允许 + 有直射太阳 + 镜头朝向太阳侧时渲染
    camera.getWorldDirection(viewDir);
    const sunDot = viewDir.dot(weather.direction);
    const showShafts = enabled && shaftsAllowed && allowShafts && !showroom && sunVis > 0.02 && sunDot > 0.18 && weather.wet < 0.85;
    shafts.mesh.visible = showShafts;
    if (showShafts) {
      // 按 96m 世界网格锚定在前方 125m 的向阳空中，驾驶时不滑移
      const aheadX = camera.position.x + (viewDir.x * 0.65 + weather.direction.x * 0.35) * 125;
      const aheadZ = camera.position.z + (viewDir.z * 0.65 + weather.direction.z * 0.35) * 125;
      const qx = Math.round(aheadX / 96) * 96;
      const qz = Math.round(aheadZ / 96) * 96;
      groundProbe.set(qx, 0, qz);
      const baseY = Math.max(-2, (world?.heightAt ? world.heightAt(groundProbe) : 0) - 2);
      shafts.uniforms.uOrigin.value.set(qx, baseY, qz);
      shafts.uniforms.uFogFar.value = fogFar;
      // 黄昏低太阳最明显，正午保持克制
      shafts.uniforms.uStrength.value = sunVis * (0.048 + 0.125 * lowSun) * (1 - weather.wet * 0.72);
    } else {
      shafts.uniforms.uStrength.value = 0;
    }

    // 2. 山谷与晨间/湖滨薄雾：仅在相机靠近四个自然盆地时渲染（市区自动 0 draw call）
    let nearBasin = false;
    if (enabled && mistAllowed && !showroom) {
      const limit = Math.min(fogFar + 180, 640);
      for (const b of mist.basins) {
        const d = Math.hypot(camera.position.x - b.x, camera.position.z - b.z) - b.r;
        if (d < limit) { nearBasin = true; break; }
      }
    }
    mist.mesh.visible = nearBasin;
    if (nearBasin) {
      mist.uniforms.uFogFar.value = fogFar;
      const timeBase = THREE.MathUtils.lerp(0.24 + 0.18 * lowSun, 0.14, night);
      mist.uniforms.uDensity.value = Math.min(0.42, timeBase + 0.08 * weather.wet + 0.14 * fogFactor);
    }
  }

  return {
    update,
    setEnabled(v) { enabled = Boolean(v); },
    setPolicy({ shafts: s = shaftsAllowed, mist: m = mistAllowed } = {}) {
      shaftsAllowed = Boolean(s);
      mistAllowed = Boolean(m);
    },
    debug() {
      return {
        enabled,
        shaftsAllowed,
        mistAllowed,
        shaftsVisible: shafts.mesh.visible,
        shaftStrength: shafts.uniforms.uStrength.value,
        mistVisible: mist.mesh.visible,
        mistDensity: mist.uniforms.uDensity.value,
      };
    },
  };
}
