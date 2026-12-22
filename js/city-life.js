import * as THREE from 'three';
import { boxBatch } from './scene-detail.js';

// P38 店铺夜间分组亮度：4 档营业状态，看板亮度上限压在泛光阈值下防止夜间过曝
const SHOP_GROUPS = [
  { name: 'late', window: 0.92, sign: 0.48, warm: 0.85 },    // 深夜营业（暖亮橱窗 + 克制招牌）
  { name: 'evening', window: 0.62, sign: 0.38, warm: 0.50 }, // 晚间正常营业
  { name: 'closing', window: 0.24, sign: 0.16, warm: 0.25 }, // 临近打烊（留夜灯）
  { name: 'closed', window: 0.06, sign: 0.04, warm: 0.10 },  // 已打烊
];

// Only dress the north/south walls; the existing P10 shops use east/west walls.
// Stack signs, canopies and shop counters in one atlas, not one texture per shop.
export function dressBlocks(world, mobile) {
  const canvas = document.createElement('canvas');
  canvas.width = 1024; canvas.height = 1024;
  const ctx = canvas.getContext('2d');
  const names = ['晨光花房   /   FLORA', '街角咖啡   /   ROAST', '城市书局   /   BOOKS', '沿途单车   /   CYCLE'];
  const palette = ['#286353','#a44f35','#244665','#a07230'];
  for (let i=0; i<4; i++) {
    const y = i*256;
    ctx.fillStyle = palette[i]; ctx.fillRect(0,y,1024,256);
    ctx.fillStyle = '#fff3cd'; ctx.font='bold 52px sans-serif'; ctx.textAlign='center';
    ctx.fillText(names[i],512,y+64);
    ctx.fillStyle = '#182931'; ctx.fillRect(0,y+82,1024,174);
    for (let j=0;j<8;j++) {
      const x = 10+j*127;
      const glow = ctx.createLinearGradient(0,y+88,0,y+220);
      glow.addColorStop(0,'#ffdf9e'); glow.addColorStop(1,'#543a2e');
      ctx.fillStyle = glow; ctx.fillRect(x,y+90,114,151);
      for (let k=0;k<5;k++) {
        const h = 14 + (j*7+k*13+i*11)%31;
        ctx.fillStyle = k%2 ? palette[i] : '#453929'; ctx.fillRect(x+6+k*21,y+206-h,16,h);
      }
      ctx.fillStyle='#2d2726';ctx.fillRect(x,y+206,114,9);
      ctx.fillRect(x+53,y+90,5,151);
    }
    // Recessed double doors, kick plates and pulls break the run of display bays.
    ctx.fillStyle='#202629'; ctx.fillRect(434,y+84,156,172);
    for (const x of [442,516]) {
      ctx.fillStyle='#415358'; ctx.fillRect(x,y+91,66,155);
      ctx.fillStyle='#b6a381'; ctx.fillRect(x,y+92,66,18);
      ctx.fillStyle='#eed9ab'; ctx.fillRect(x<500?x+53:x+9,y+157,4,32);
      ctx.fillStyle='#888478'; ctx.fillRect(x,y+230,66,15);
    }
  }
  const pos=[], uv=[], indices=[], boxes=[], colors=[], shopLight=[], placed=[];
  function box(row,color) { boxes.push(row); colors.push(color); }
  for (const [i,b] of world.bldColliders.entries()) {
    if (mobile && i%2) continue;
    const side = Math.sign(Math.round((b.z-90)/130)*130 + 90-b.z) || 1;
    const z = b.z + side*b.hd, w = Math.min(11,b.hw*1.27), x=b.x;
    if ([-.5,0,.5].some(k=>world.onAnyRoad({x:x+w*k,z:z+side*1.1}))) continue;
    const label = (i*3 + Math.floor(b.x)) & 3;
    // 按业态与确定性哈希分配夜间亮度组（咖啡店偏向晚间/深夜亮灯，其余错落明暗）
    const hash = Math.abs((i * 17 + Math.floor(b.x) * 3 + Math.floor(b.z)) % 10);
    const groupIdx = label === 1 ? (hash < 5 ? 0 : hash < 8 ? 1 : 2)
      : (hash < 3 ? 0 : hash < 6 ? 1 : hash < 8 ? 2 : 3);
    const grp = SHOP_GROUPS[groupIdx];
    const left=x-side*w/2, right=x+side*w/2, face=z+side*.075, n=pos.length/3;
    pos.push(left,.04,face,right,.04,face,right,3.2,face,left,3.2,face);
    const top=1-label*.25-.002, bottom=top-.246;
    uv.push(0,bottom,1,bottom,1,top,0,top);
    for (let k=0;k<4;k++) shopLight.push(grp.window, grp.sign, grp.warm);
    indices.push(n,n+1,n+2,n,n+2,n+3);
    box([x,.032,z+side*.59,w+.36,.064,1.18],0x938c80);
    box([x,2.28,z+side*.5,w+.18,.12,1],Number('0x'+palette[label].slice(1)));
    box([x,2.19,z+side*.99,w+.18,.12,.045],0xf0cda2);
    if (!mobile) for (const sign of [-1,1]) {
      const px = x+sign*(w*.5-.5);
      box([px,.24,z+side*.53,.86,.48,.64],0x836954);
      box([px,.63,z+side*.53,.91,.36,.69],0x496632);
    }
    placed.push({ x, z, side, w, label, group: grp.name, groupIdx });
  }
  if (!indices.length) return;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));
  geo.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
  geo.setAttribute('aShopLight',new THREE.Float32BufferAttribute(shopLight,3));
  geo.setIndex(indices); geo.computeVertexNormals();
  const map=new THREE.CanvasTexture(canvas); map.colorSpace=THREE.SRGBColorSpace; map.anisotropy=4;
  const mat=new THREE.MeshStandardMaterial({map,emissiveMap:map,emissive:0xffffff,roughness:.56});
  mat.customProgramCacheKey = () => 'city-shops-grouped-v1';
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = 'attribute vec3 aShopLight;\nvarying vec3 vShopLight;\nvarying vec2 vShopUv;\n'
      + shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n  vShopLight = aShopLight;\n  vShopUv = uv;');
    shader.fragmentShader = 'varying vec3 vShopLight;\nvarying vec2 vShopUv;\n'
      + shader.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        // 图集每条带顶部 32% 为招牌，底部 68% 为橱窗与门面；分别受分组亮度控制且招牌设硬上限防过曝
        float bandV = fract(vShopUv.y * 4.0);
        float isSign = smoothstep(0.66, 0.70, bandV);
        float gain = mix(vShopLight.x, vShopLight.y, isSign);
        vec3 warmTint = mix(vec3(0.92, 0.96, 1.04), vec3(1.04, 0.92, 0.78), vShopLight.z);
        totalEmissiveRadiance *= gain * warmTint;
        totalEmissiveRadiance = mix(totalEmissiveRadiance, min(totalEmissiveRadiance, vec3(0.56)), isSign);`);
  };
  const shops=new THREE.Mesh(geo,mat); shops.name='neighbourhood-shops'; shops.receiveShadow=true;
  shops.userData.shops = placed;
  world.group.add(shops);
  const batch=boxBatch(world.group,'neighbourhood-awnings',new THREE.MeshStandardMaterial({roughness:.78}),boxes);
  const tint=new THREE.Color();
  colors.forEach((c,i)=>batch.setColorAt(i,tint.setHex(c)));
  return mat;
}

// ---- P38 街道设施：长椅、垃圾桶、自行车架、户外咖啡座（合并为 1 个 InstancedMesh，经 visibility 分区）----
export function buildStreetFurniture(scene, world, scenery, mobile) {
  const ROAD_MARGIN = 0.68;
  const xs = [810, 930, 1050, 1170, 1290];
  const zs = [90, 220, 350, 480, 610];
  const lampList = scenery?.streetLamps ?? [];
  const p10Group = scene.getObjectByName('p10-storefronts');
  const p10Boxes = (p10Group?.userData?.facades ?? []).flatMap((f) => f.boxes.map(([x, , z, w, , d]) => ({
    x, z, hw: w / 2, hd: d / 2,
  })));
  const placedBoxes = [];

  const overlaps = (a, b, m = 0) => Math.abs(a.x - b.x) < a.hw + b.hw + m && Math.abs(a.z - b.z) < a.hd + b.hd + m;
  function canPlace(x, z, hw, hd) {
    const box = { x, z, hw, hd };
    for (const dx of [-(hw + ROAD_MARGIN), 0, hw + ROAD_MARGIN]) {
      for (const dz of [-(hd + ROAD_MARGIN), 0, hd + ROAD_MARGIN]) {
        const p = { x: x + dx, z: z + dz };
        if (world.onAnyRoad(p) || world.surfaceAt(p) !== null) return false;
      }
    }
    if (world.bldColliders.some((b) => overlaps(box, b, 0.25))) return false;
    if (p10Boxes.some((b) => overlaps(box, b, 0.35))) return false;
    if (lampList.some(([lx, lz]) => Math.hypot(x - lx, z - lz) < Math.max(hw, hd) + 1.1)) return false;
    if (placedBoxes.some((b) => overlaps(box, b, 0.45))) return false;
    return true;
  }

  const rows = []; // { x, y, z, sx, sy, sz, ry, color }
  const items = [];
  const push = (x, y, z, sx, sy, sz, ry, color) => rows.push({ x, y, z, sx, sy, sz, ry, color });
  // 将局部坐标 (lx, ly, lz) 按中心 (cx, baseY, cz) 与朝向 ry 转为世界坐标
  function part(cx, baseY, cz, ry, lx, ly, lz, sx, sy, sz, color) {
    const c = Math.cos(ry), s = Math.sin(ry);
    const wx = cx + lx * c + lz * s;
    const wz = cz - lx * s + lz * c;
    push(wx, baseY + ly, wz, sx, sy, sz, ry, color);
  }

  function addBench(cx, cz, ry) {
    const baseY = 0.04;
    const wood = 0x9b6b43, frame = 0x2b3036;
    part(cx, baseY, cz, ry, 0, 0.44, 0, 1.65, 0.07, 0.48, wood);        // 座板
    part(cx, baseY, cz, ry, 0, 0.76, -0.20, 1.65, 0.36, 0.06, wood);    // 靠背
    for (const sx of [-0.68, 0.68]) {
      part(cx, baseY, cz, ry, sx, 0.22, 0, 0.08, 0.44, 0.46, frame);    // 椅腿
      part(cx, baseY, cz, ry, sx, 0.58, -0.02, 0.06, 0.06, 0.42, frame); // 扶手
    }
    const alongZ = Math.abs(Math.sin(ry)) > 0.5;
    const hw = alongZ ? 0.40 : 0.90, hd = alongZ ? 0.90 : 0.40;
    items.push({ kind: 'bench', x: cx, z: cz, hw, hd, ry });
    placedBoxes.push({ x: cx, z: cz, hw, hd });
  }

  function addTrashBin(cx, cz, ry) {
    const baseY = 0.04;
    part(cx, baseY, cz, ry, 0, 0.42, 0, 0.44, 0.84, 0.44, 0x323840);     // 桶身
    part(cx, baseY, cz, ry, 0, 0.88, 0, 0.48, 0.09, 0.48, 0x3b7a57);     // 分类顶盖
    part(cx, baseY, cz, ry, 0, 0.68, 0.21, 0.28, 0.12, 0.04, 0x181c20);  // 投递口
    items.push({ kind: 'bin', x: cx, z: cz, hw: 0.30, hd: 0.30, ry });
    placedBoxes.push({ x: cx, z: cz, hw: 0.30, hd: 0.30 });
  }

  function addBikeRack(cx, cz, ry) {
    const baseY = 0.04;
    const steel = 0x8f98a2, base = 0x2a2f36;
    part(cx, baseY, cz, ry, 0, 0.03, 0, 1.90, 0.05, 0.46, base);         // 底板
    for (const sx of [-0.70, 0, 0.70]) {
      part(cx, baseY, cz, ry, sx, 0.64, 0, 0.05, 0.05, 0.56, steel);     // 顶部横梁
      part(cx, baseY, cz, ry, sx, 0.33, -0.26, 0.05, 0.62, 0.05, steel); // 左侧立管
      part(cx, baseY, cz, ry, sx, 0.33, 0.26, 0.05, 0.62, 0.05, steel);  // 右侧立管
    }
    const alongZ = Math.abs(Math.sin(ry)) > 0.5;
    const hw = alongZ ? 0.36 : 1.00, hd = alongZ ? 1.00 : 0.36;
    items.push({ kind: 'bikeRack', x: cx, z: cz, hw, hd, ry });
    placedBoxes.push({ x: cx, z: cz, hw, hd });
  }

  function addCafeSeat(cx, cz, ry, umbrellaColor) {
    const baseY = 0.04;
    const pole = 0x343940, wood = 0xa87c52, chair = 0x4b5560;
    part(cx, baseY, cz, ry, 0, 0.36, 0, 0.08, 0.72, 0.08, pole);             // 桌腿
    part(cx, baseY, cz, ry, 0, 0.74, 0, 0.88, 0.06, 0.88, wood);             // 桌面
    for (const sx of [-0.72, 0.72]) {
      part(cx, baseY, cz, ry, sx, 0.24, 0, 0.42, 0.42, 0.42, chair);         // 座椅
      part(cx, baseY, cz, ry, sx * 1.22, 0.58, 0, 0.06, 0.46, 0.42, chair);  // 椅背
    }
    // 遮阳伞杆 + 伞顶
    part(cx, baseY, cz, ry, 0, 1.56, 0, 0.05, 1.62, 0.05, pole);
    part(cx, baseY, cz, ry, 0, 2.38, 0, 1.88, 0.14, 1.88, umbrellaColor);
    items.push({ kind: 'cafeSeat', x: cx, z: cz, hw: 1.05, hd: 1.05, ry });
    placedBoxes.push({ x: cx, z: cz, hw: 1.05, hd: 1.05 });
  }

  // 1. 沿主干道人行道外缘（±8.55m，避开路面 6.65m 与巷道交叉口）布设长椅、垃圾桶、自行车架
  let slot = 0;
  for (const sx of xs) {
    for (let zi = 0; zi < zs.length - 1; zi++) {
      const zMid = (zs[zi] + zs[zi + 1]) / 2;
      for (const side of [-1, 1]) {
        const px = sx + side * 8.55;
        const ry = side > 0 ? -Math.PI / 2 : Math.PI / 2;
        const stride = mobile ? 2 : 1;
        if (slot++ % stride === 0) {
          const zBench = zMid - 28;
          if (canPlace(px, zBench, 0.42, 0.92)) addBench(px, zBench, ry);
          const zBin = zMid - 25.8;
          if (canPlace(px, zBin, 0.32, 0.32)) addTrashBin(px, zBin, ry);
        }
        if ((slot % 3) === 0 && (!mobile || slot % 2 === 0)) {
          const zRack = zMid + 27;
          if (canPlace(px, zRack, 0.38, 1.02)) addBikeRack(px, zRack, ry);
        }
      }
    }
  }
  for (const sz of zs) {
    for (let xi = 0; xi < xs.length - 1; xi++) {
      const xMid = (xs[xi] + xs[xi + 1]) / 2;
      for (const side of [-1, 1]) {
        const pz = sz + side * 8.55;
        const ry = side > 0 ? Math.PI : 0;
        if (slot++ % (mobile ? 3 : 2) === 0) {
          const xBench = xMid + 25;
          if (canPlace(xBench, pz, 0.92, 0.42)) addBench(xBench, pz, ry);
          const xBin = xMid + 27.2;
          if (canPlace(xBin, pz, 0.32, 0.32)) addTrashBin(xBin, pz, ry);
        }
        if (slot % 4 === 0 && (!mobile || slot % 2 === 0)) {
          const xRack = xMid - 25;
          if (canPlace(xRack, pz, 1.02, 0.38)) addBikeRack(xRack, pz, ry);
        }
      }
    }
  }

  // 2. 在沿街商铺退界广场布设户外座位（优先街角咖啡与晨光花房，严格做净空审计）
  const shopMesh = world.group.getObjectByName('neighbourhood-shops');
  const shops = shopMesh?.userData?.shops ?? [];
  const umbrellaPalette = [0xc96b4b, 0x3b7265, 0xc79a4b, 0x456382];
  for (let i = 0; i < shops.length; i++) {
    const s = shops[i];
    if (s.label !== 0 && s.label !== 1) continue; // 晨光花房 / 街角咖啡
    if (mobile && i % 2 === 1) continue;
    const cz = s.z + s.side * 2.55;
    const ry = s.side > 0 ? 0 : Math.PI;
    for (const off of [-2.4, 2.4]) {
      const cx = s.x + off;
      if (canPlace(cx, cz, 1.08, 1.08)) {
        addCafeSeat(cx, cz, ry, umbrellaPalette[i % umbrellaPalette.length]);
      }
    }
  }

  const geo = new THREE.BoxGeometry(1, 1, 1);
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.78, metalness: 0.14 });
  const mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, rows.length));
  mesh.name = 'city-street-furniture';
  mesh.castShadow = !mobile;
  mesh.receiveShadow = true;
  mesh.userData.range = [260, 190]; // 由 visibility.js 分区裁剪，出城 0 三角形
  mesh.userData.items = items;

  const dummy = new THREE.Object3D();
  const tint = new THREE.Color();
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    dummy.position.set(r.x, r.y, r.z);
    dummy.rotation.set(0, r.ry, 0);
    dummy.scale.set(r.sx, r.sy, r.sz);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
    mesh.setColorAt(i, tint.setHex(r.color));
  }
  mesh.count = rows.length;
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  scene.add(mesh);
  return { mesh, items, obstacles: placedBoxes };
}

// ---- P38 城市行人：单批次 InstancedMesh + 顶点着色器步态摆动，仅在人行道安全区巡行 ----
function buildPedestrianGeometry() {
  // 将头、躯干、左/右臂、左/右腿合并为 1 个 BufferGeometry，通过 aLimb/aPivot 驱动自然步行动画
  const parts = [
    // [x, y, z, sx, sy, sz, limb(0=躯干,1=左腿/右臂,-1=右腿/左臂), pivotY, colorRGB, useInstanceTint]
    [0, 1.56, 0, 0.24, 0.25, 0.24, 0, 1.0, [0.88, 0.73, 0.62], 0],        // 头
    [0, 1.66, -0.02, 0.26, 0.11, 0.26, 0, 1.0, [0.18, 0.15, 0.13], 0],    // 头发
    [0, 1.12, 0, 0.40, 0.56, 0.24, 0, 1.0, [0.95, 0.95, 0.95], 1],        // 上衣（乘以实例色）
    [0, 1.14, -0.15, 0.28, 0.36, 0.10, 0, 1.0, [0.24, 0.27, 0.31], 0],    // 背包
    [-0.27, 1.10, 0, 0.12, 0.50, 0.13, -1, 1.34, [0.90, 0.90, 0.90], 1],  // 左臂
    [0.27, 1.10, 0, 0.12, 0.50, 0.13, 1, 1.34, [0.90, 0.90, 0.90], 1],    // 右臂
    [-0.11, 0.44, 0, 0.15, 0.78, 0.16, 1, 0.84, [0.22, 0.26, 0.33], 0],   // 左腿
    [0.11, 0.44, 0, 0.15, 0.78, 0.16, -1, 0.84, [0.22, 0.26, 0.33], 0],   // 右腿
  ];
  const base = new THREE.BoxGeometry(1, 1, 1);
  const bPos = base.attributes.position.array;
  const bNorm = base.attributes.normal.array;
  const bIdx = base.index.array;
  const vPerBox = bPos.length / 3;
  const totalV = vPerBox * parts.length;
  const pos = new Float32Array(totalV * 3);
  const norm = new Float32Array(totalV * 3);
  const col = new Float32Array(totalV * 3);
  const limb = new Float32Array(totalV * 3); // [limbSign, pivotY, tintWeight]
  const idx = new Uint16Array(bIdx.length * parts.length);

  for (let p = 0; p < parts.length; p++) {
    const [cx, cy, cz, sx, sy, sz, lSign, pivY, rgb, tintW] = parts[p];
    const vOff = p * vPerBox;
    for (let i = 0; i < vPerBox; i++) {
      pos[(vOff + i) * 3] = cx + bPos[i * 3] * sx;
      pos[(vOff + i) * 3 + 1] = cy + bPos[i * 3 + 1] * sy;
      pos[(vOff + i) * 3 + 2] = cz + bPos[i * 3 + 2] * sz;
      norm[(vOff + i) * 3] = bNorm[i * 3];
      norm[(vOff + i) * 3 + 1] = bNorm[i * 3 + 1];
      norm[(vOff + i) * 3 + 2] = bNorm[i * 3 + 2];
      col[(vOff + i) * 3] = rgb[0];
      col[(vOff + i) * 3 + 1] = rgb[1];
      col[(vOff + i) * 3 + 2] = rgb[2];
      limb[(vOff + i) * 3] = lSign;
      limb[(vOff + i) * 3 + 1] = pivY;
      limb[(vOff + i) * 3 + 2] = tintW;
    }
    const iOff = p * bIdx.length;
    for (let i = 0; i < bIdx.length; i++) idx[iOff + i] = bIdx[i] + vOff;
  }
  base.dispose();
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setAttribute('aLimb', new THREE.BufferAttribute(limb, 3));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  return geo;
}

export function createPedestrians(scene, world, furnitureObstacles = [], mobile = false) {
  const xs = [810, 930, 1050, 1170, 1290];
  const zs = [90, 220, 350, 480, 610];
  const segments = [];
  const safePoint = (x, z) => {
    for (const dx of [-0.45, 0, 0.45]) for (const dz of [-0.45, 0, 0.45]) {
      const p = { x: x + dx, z: z + dz };
      if (world.onAnyRoad(p) || world.surfaceAt(p) !== null) return false;
    }
    if (world.bldColliders.some((b) => Math.abs(x - b.x) < b.hw + 0.45 && Math.abs(z - b.z) < b.hd + 0.45)) return false;
    if (furnitureObstacles.some((b) => Math.abs(x - b.x) < b.hw + 0.35 && Math.abs(z - b.z) < b.hd + 0.35)) return false;
    return true;
  };
  const trySegment = (ax, az, bx, bz) => {
    const len = Math.hypot(bx - ax, bz - az);
    if (len < 16) return;
    const steps = Math.ceil(len / 3);
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      if (!safePoint(ax + (bx - ax) * t, az + (bz - az) * t)) return;
    }
    segments.push({ ax, az, bx, bz, len });
  };

  // 从主干道人行道外侧步径（±7.52m，位于 6.14~7.94m 混凝土人行道上，避开主路口与中段巷道）提取安全步行段
  for (const sx of xs) {
    for (let zi = 0; zi < zs.length - 1; zi++) {
      const z0 = zs[zi] + 11, z1 = zs[zi + 1] - 11, zMid = (zs[zi] + zs[zi + 1]) / 2;
      for (const side of [-1, 1]) {
        const px = sx + side * 7.52;
        trySegment(px, z0, px, zMid - 8.5);
        trySegment(px, zMid + 8.5, px, z1);
      }
    }
  }
  for (const sz of zs) {
    for (let xi = 0; xi < xs.length - 1; xi++) {
      const x0 = xs[xi] + 11, x1 = xs[xi + 1] - 11, xMid = (xs[xi] + xs[xi + 1]) / 2;
      for (const side of [-1, 1]) {
        const pz = sz + side * 7.52;
        trySegment(x0, pz, xMid - 8.5, pz);
        trySegment(xMid + 8.5, pz, x1, pz);
      }
    }
  }

  const maxCount = mobile ? 24 : 48;
  const jacketPalette = [
    0xc95244, 0x3b6e8c, 0xd49a3a, 0x4b7d5c, 0x7b5d8a, 0xd0d4dc, 0x3a424e, 0xb86d4b,
  ];
  const walkers = [];
  for (let i = 0; i < Math.min(maxCount, segments.length); i++) {
    const seg = segments[(i * 7 + 3) % segments.length];
    const t = ((i * 0.37) % 0.72) + 0.14;
    const dir = i % 2 === 0 ? 1 : -1;
    const speed = 1.15 + ((i * 13) % 9) * 0.055; // 1.15 ~ 1.60 m/s
    walkers.push({
      seg, t, dir, speed,
      x: seg.ax + (seg.bx - seg.ax) * t,
      z: seg.az + (seg.bz - seg.az) * t,
      yaw: Math.atan2((seg.bx - seg.ax) * dir, (seg.bz - seg.az) * dir),
      phase: (i * 1.73) % (Math.PI * 2),
      color: jacketPalette[i % jacketPalette.length],
    });
  }

  const geo = buildPedestrianGeometry();
  const phases = new Float32Array(Math.max(1, walkers.length));
  for (let i = 0; i < walkers.length; i++) phases[i] = walkers[i].phase;
  geo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(phases, 1));

  const uPedTime = { value: 0 };
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.86, metalness: 0.02, vertexColors: true });
  mat.customProgramCacheKey = () => 'city-pedestrians-v1';
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uPedTime = uPedTime;
    shader.vertexShader = 'attribute vec3 aLimb;\nattribute float aPhase;\nuniform float uPedTime;\n'
      + shader.vertexShader
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          float stride = sin(uPedTime * 5.6 + aPhase);
          if (abs(aLimb.x) > 0.5) {
            float ang = stride * aLimb.x * 0.44;
            float dy = transformed.y - aLimb.y;
            float dz = transformed.z;
            float ca = cos(ang), sa = sin(ang);
            transformed.y = aLimb.y + dy * ca - dz * sa;
            transformed.z = dy * sa + dz * ca;
          } else {
            transformed.y += abs(stride) * 0.028;
          }`)
        .replace('#include <color_vertex>', `#include <color_vertex>
          #ifdef USE_INSTANCING_COLOR
            vColor.xyz = mix(color.xyz, color.xyz * instanceColor.xyz, aLimb.z);
          #endif`);
  };

  const mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, walkers.length));
  mesh.name = 'city-pedestrians';
  mesh.count = walkers.length;
  mesh.castShadow = !mobile;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;

  const dummy = new THREE.Object3D();
  const tint = new THREE.Color();
  function syncMatrices() {
    for (let i = 0; i < walkers.length; i++) {
      const w = walkers[i];
      dummy.position.set(w.x, 0.12, w.z);
      dummy.rotation.set(0, w.yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  }
  for (let i = 0; i < walkers.length; i++) mesh.setColorAt(i, tint.setHex(walkers[i].color));
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  syncMatrices();
  scene.add(mesh);

  return {
    mesh,
    count: walkers.length,
    update(dt, camPos, showroom) {
      // 仅当相机在城区周边 260m 内且非展厅时更新与绘制（出城 0 draw call）
      const inCity = !showroom && walkers.length > 0 && camPos
        && camPos.x > 540 && camPos.x < 1560 && camPos.z > -180 && camPos.z < 880;
      mesh.visible = inCity;
      if (!inCity) return;
      uPedTime.value += dt;
      for (let i = 0; i < walkers.length; i++) {
        const w = walkers[i];
        w.t += (w.speed * dt / w.seg.len) * w.dir;
        if (w.t >= 1) { w.t = 1; w.dir = -1; }
        else if (w.t <= 0) { w.t = 0; w.dir = 1; }
        w.x = w.seg.ax + (w.seg.bx - w.seg.ax) * w.t;
        w.z = w.seg.az + (w.seg.bz - w.seg.az) * w.t;
        w.yaw = Math.atan2((w.seg.bx - w.seg.ax) * w.dir, (w.seg.bz - w.seg.az) * w.dir);
      }
      syncMatrices();
    },
    positions() { return walkers.map(({ x, z }) => ({ x, z })); },
  };
}

// One additive footprint batch instead of a point light per lamp. The depth test
// keeps the light behind cars and walls; no shadow maps or depth writes.
export function streetPools(parent, lamps) {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const ctx = c.getContext('2d');
  const falloff = ctx.createRadialGradient(64,64,0,64,64,64);
  falloff.addColorStop(0,'rgba(255,255,255,.95)');
  falloff.addColorStop(.45,'rgba(255,255,255,.34)');
  falloff.addColorStop(1,'rgba(255,255,255,0)');
  ctx.fillStyle = falloff; ctx.fillRect(0,0,128,128);
  const mat = new THREE.MeshBasicMaterial({map:new THREE.CanvasTexture(c),color:0xffbf79,
    transparent:true, depthWrite:false, blending:THREE.AdditiveBlending, fog:false});
  const geo = new THREE.PlaneGeometry(15,15).rotateX(-Math.PI/2);
  const pools = new THREE.InstancedMesh(geo,mat,lamps.length);
  const matrix = new THREE.Matrix4();
  lamps.forEach(([x,z],i)=>pools.setMatrixAt(i,matrix.makeTranslation(x,.134,z)));
  pools.name = 'city-lamp-pools';
  pools.userData.skipGBuffer = true;
  pools.renderOrder = -1;
  parent.add(pools);
  return pools;
}
