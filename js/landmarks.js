// landmarks.js — P16.1 地标与观景台：南城出口牌坊 / 乡村驿站加油棚 / 山顶观景平台
// 程序化几何，InstancedMesh 批量（每种材质 1 个 draw call）。
// 地标同时是快速传送点（game.js 读 list，map-view.js 画已发现的图标）。
// 位置约束：离最近路面 ≥ 6 m（不占道），不落在建筑内（world.bldColliders）。
import * as THREE from 'three';
import { boxBatch } from './scene-detail.js';

// 位置由 world 提供（调用方在 buildWorld 之后算好净空再传入）
export function buildLandmarks(scene, world, spots) {
  const group = new THREE.Group();
  group.name = 'landmarks';
  const stone = new THREE.MeshStandardMaterial({ color: 0x8a3b2e, roughness: .85 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x2a2f33, roughness: .7, metalness: .3 });
  const light = new THREE.MeshStandardMaterial({ color: 0xfff1c8, emissive: 0xffd27a, emissiveIntensity: .9, roughness: .4 });
  const concrete = new THREE.MeshStandardMaterial({ color: 0x9aa0a3, roughness: .95 });
  const rail = new THREE.MeshStandardMaterial({ color: 0xd8dde0, roughness: .5, metalness: .6 });
  const glow = new THREE.MeshBasicMaterial({ color: 0x7fe8ff });
  const stoneItems = [], darkItems = [], lightItems = [], concreteItems = [], railItems = [];

  // spot 为扁平结构 {x, z, yaw, offset}（findLandmarkSpot 返回）
  const at = (s) => { const y = world.heightAt({ x: s.x, z: s.z }); return { x: s.x, z: s.z, y: Number.isFinite(y) ? y : 0 }; };

  // ---- 南城出口：两柱一门楼的牌坊 ----
  {
    const s = spots.find((p) => p.id === 'south_gate');
    if (s) {
      const { x, z, y } = at(s);
      const yaw = s.yaw ?? 0;
      const cx = Math.cos(yaw), sz = Math.sin(yaw);
      // 两根立柱（沿门横向 ±5m）
      for (const t of [-5, 5]) stoneItems.push([x + cx * t, y + 3.5, z - sz * t, 1.1, 7, 1.1, yaw]);
      // 横梁 + 门楼顶
      darkItems.push([x, y + 7.2, z, 12.2, 0.8, 1.6, yaw]);
      darkItems.push([x, y + 8.0, z, 13.6, 0.5, 2.4, yaw]);
      // 匾额（发光）
      lightItems.push([x, y + 6.6, z, 6, 1.1, .3, yaw]);
    }
  }
  // ---- 乡村驿站：加油棚（4 柱 + 顶棚 + 加油机） ----
  {
    const s = spots.find((p) => p.id === 'valley_depot');
    if (s) {
      const { x, z, y } = at(s);
      const yaw = s.yaw ?? 0;
      for (const [dx, dz] of [[-4, -3], [4, -3], [-4, 3], [4, 3]]) {
        const rx = dx * Math.cos(yaw) - dz * Math.sin(yaw), rz = dx * Math.sin(yaw) + dz * Math.cos(yaw);
        darkItems.push([x + rx, y + 2.2, z + rz, .35, 4.4, .35]);
      }
      concreteItems.push([x, y + 4.6, z, 10, .35, 7.5, yaw]);
      // 檐口灯带
      lightItems.push([x, y + 4.35, z, 9.4, .18, .18, yaw]);
      // 两台加油机
      for (const t of [-2.2, 2.2]) darkItems.push([x + Math.cos(yaw) * t, y + .9, z - Math.sin(yaw) * t, .8, 1.8, .55, yaw]);
    }
  }
  // ---- 山顶观景台：半圆平台 + 护栏 + 标识柱 ----
  {
    const s = spots.find((p) => p.id === 'summit_view');
    if (s) {
      const { x, z, y } = at(s);
      // 平台（厚板）
      concreteItems.push([x, y + .15, z, 14, .3, 9, s.yaw ?? 0]);
      // 三面护栏（沿平台边）。平台局部坐标：局部 X 为横向（14m）、局部 Z 为纵向（9m）；
      // 世界坐标 = (x,z) + R(yaw)·(lx, lz)，其中 R(yaw) 把局部 +Z 转到道路切线方向。
      const yaw = s.yaw ?? 0, cx = Math.cos(yaw), sz = Math.sin(yaw);
      const W = (lx, lz) => [x + lx * cx + lz * sz, z - lx * sz + lz * cx];
      // 局部 box 默认长边沿 X；要让栏杆沿局部 Z 方向，需绕 Y 转 yaw + π/2
      const railAt = (lx, lz, len, alongZ) => { const [wx, wz] = W(lx, lz); railItems.push([wx, y + 1.05, wz, len, .1, .1, yaw + (alongZ ? Math.PI / 2 : 0)]); };
      railAt(0, 4.4, 14, false);       // 后沿（横向）
      railAt(-6.9, 0, 9, true);        // 左沿（纵向）
      railAt(6.9, 0, 9, true);         // 右沿（纵向）
      // 护栏立柱（三面各几根）
      for (let i = -6; i <= 6; i += 2) { const [wx, wz] = W(i, 4.4); darkItems.push([wx, y + .55, wz, .12, 1.1, .12]); }
      for (let j = -4; j <= 4; j += 2) for (const i of [-6.9, 6.9]) { const [wx, wz] = W(i, j); darkItems.push([wx, y + .55, wz, .12, 1.1, .12]); }
      // 标识柱（发光）
      darkItems.push([x - 5.5 * cx, y + 1.6, z - 5.5 * sz, .5, 3.2, .5]);
      glow.userData = glow.userData || {};
    }
  }
  // Relay hut, striped antenna and beacon share the existing instance batches.
  const relay = spots.find(s => s.id === 'valley_relay');
  if (relay) {
    const { x, y, z } = at(relay);
    concreteItems.push([x,y+1.8,z,6,3.6,5]);
    darkItems.push([x,y+3.8,z,6.6,.4,5.6]);
    for (const side of [-1,1]) {
      lightItems.push([x+side*3.01,y+2.5,z,.08,.5,3]);
      darkItems.push([x,y+1.3,z+side*2.51,1.6,2.6,.08]);
    }
    for (let i=0;i<8;i++) {
      const w = 1.6 - i*.16;
      (i%2 ? railItems : stoneItems).push([x,y+5.5+i*3,z,w,3,w]);
    }
    for (const h of [17,23]) {
      darkItems.push([x,y+h,z,6,.25,.25]);
      for (const side of [-1,1]) railItems.push([x+side*2.8,y+h,z,.22,3,.22]);
    }
    lightItems.push([x,y+28.6,z,1.1,1.2,1.1]);
    world.relayCollider = { x, z, hw: 3, hd: 2.5 };
    // Reflectors just inside both entrances are visible without a map marker.
    for (const t of [.035,.965]) {
      const p = world.relay.curve.getPointAt(t), d = world.relay.curve.getTangentAt(t);
      for (const side of [-4,4]) {
        const px = p.x + d.z*side, pz = p.z - d.x*side;
        darkItems.push([px,p.y+.65,pz,.22,1.3,.22]);
        lightItems.push([px,p.y+1.2,pz,.25,.25,.25]);
      }
    }
  }
  boxBatch(group, 'landmark-stone', stone, stoneItems, true);
  boxBatch(group, 'landmark-dark', dark, darkItems, true);
  boxBatch(group, 'landmark-light', light, lightItems);
  boxBatch(group, 'landmark-concrete', concrete, concreteItems, true);
  boxBatch(group, 'landmark-rail', rail, railItems);
  // 山顶标识柱顶的发光球（单个 Mesh，不做实例）
  {
    const s = spots.find((p) => p.id === 'summit_view');
    if (s) {
      const { x, z, y } = at(s);
      const yaw = s.yaw ?? 0;
      const orb = new THREE.Mesh(new THREE.SphereGeometry(.45, 12, 10), glow);
      orb.position.set(x - 5.5 * Math.cos(yaw), y + 3.4, z - 5.5 * Math.sin(yaw));
      group.add(orb);
    }
  }
  scene.add(group);
  return { group, list: spots };
}

// 找一块离道路 6–14 m、不压建筑、不压水的空地（沿道路法线向外试）
export function findLandmarkSpot(world, route, t, side = 1, offsets = [8, 11, 14, 17]) {
  const pos = route.curve.getPointAt(t);
  const tan = route.curve.getTangentAt(t).setY(0).normalize();
  const nx = tan.z * side, nz = -tan.x * side;
  for (const off of offsets) {
    const x = pos.x + nx * off, z = pos.z + nz * off;
    const d = world.distToRoads(x, z);
    if (d < 6 || d > 18) continue;
    if (world.heightAt({ x, z }) < -0.1) continue; // 水面/洼地
    if (world.bldColliders.some((b) => Math.abs(x - b.x) < b.hw + 7 && Math.abs(z - b.z) < b.hd + 7)) continue;
    return { x, z, yaw: Math.atan2(tan.x, tan.z), offset: off };
  }
  return null;
}
