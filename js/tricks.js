// tricks.js — P16.2 路边微玩法：测速相机 / 漂移区 / 跳远点
// 全部用现有物理量（player.speed / player.slip / player.pos），不加新物理。
// 自动触发、无需报名；与光柱赛事共用结算 toast 风格。
// 存档：tricks: { speedcam: {id: bestKmh}, drift: {id: score}, jump: {id: meters} }
import * as THREE from 'three';
import { boxBatch } from './scene-detail.js';

// 星级阈值（按类型）。speedcam 用车型 topSpeed 百分位：0.55/0.7/0.85
export const STARS = {
  speedcam: [0.55, 0.70, 0.85], // × spec.topSpeed
  drift: [40, 90, 160],          // 累计 |slip|·speed·dt（典型：slip .5×15m/s×4s≈30；好漂移 .8×25×5≈100）
  jump: [6, 12, 20],             // 米
};
export const TRICK_REWARD = { speedcam: [5, 10, 20], drift: [8, 15, 30], jump: [10, 20, 40] };

export function starsFor(kind, value, topSpeed = 1) {
  const th = STARS[kind];
  const v = kind === 'speedcam' ? value / topSpeed : value; // value 与 topSpeed 同为 m/s
  let n = 0;
  for (const t of th) if (v >= t) n++;
  return n;
}

// 位置：沿路线站点 + 横向覆盖整条路。返回 { id, kind, name, pos, tan, radius, route }
export function buildTrickSpots(world) {
  const at = (route, t) => {
    const pos = route.curve.getPointAt(t);
    const tan = route.curve.getTangentAt(t).setY(0).normalize();
    return { pos, tan };
  };
  const mk = (kind, id, name, route, t, radius) => {
    const { pos, tan } = at(route, t);
    return { id, kind, name, route, pos, tan, radius, x: pos.x, z: pos.z };
  };
  const HW = world.highway, C = world.country, M = world.mountainRoad, W = world.westLake, T = world.trail;
  const N = world.northInterchange.traffic;
  return [
    // 测速相机 ×4：高速直道 ×2、跨河桥（country 桥面）、北环出口
    mk('speedcam', 'cam_hw_south', '高速南段测速', HW, 0.12, 20),
    mk('speedcam', 'cam_hw_north', '高速北段测速', HW, 0.62, 20),
    mk('speedcam', 'cam_bridge', '河谷大桥测速', C, 0.5, 22),
    mk('speedcam', 'cam_north', '北环出口测速', N, 0.5, 20),
    // 漂移区 ×3：纳尔山道 2 段、镜湖西岸 1 段
    mk('drift', 'drift_naru_1', '纳尔山道 · 发卡弯', M, 0.3, 28),
    mk('drift', 'drift_naru_2', '纳尔山道 · 连续弯', M, 0.7, 28),
    mk('drift', 'drift_lake', '镜湖西岸 · 湖滨弯', W, 0.5, 26),
    // 跳远点 ×1：湖东野径（利用地形起伏）
    mk('jump', 'jump_trail', '湖东野径 · 跳台', T, 0.55, 30),
  ];
}

// 场景标记：测速相机画龙门（两根立柱 + 横杆），漂移区/跳远点画地面光圈（低多边形环）
export function buildTrickMarkers(scene, spots) {
  const group = new THREE.Group();
  group.name = 'trick-markers';
  const post = new THREE.MeshStandardMaterial({ color: 0x3a4048, roughness: .6, metalness: .5 });
  const bar = new THREE.MeshStandardMaterial({ color: 0xffcf5a, emissive: 0xffb340, emissiveIntensity: .8, roughness: .4 });
  // 漂移区 / 跳远点：路侧信标柱（发光竖条 + 顶端球），比地面光圈更易辨识且不依赖地形贴合
  const beaconDrift = new THREE.MeshStandardMaterial({ color: 0xff7ad9, emissive: 0xff4fc8, emissiveIntensity: 1.2, roughness: .4 });
  const beaconJump = new THREE.MeshStandardMaterial({ color: 0x7fe8ff, emissive: 0x3fd0ff, emissiveIntensity: 1.2, roughness: .4 });
  const posts = [], bars = [], driftPosts = [], jumpPosts = [];
  const orbs = [];
  for (const s of spots) {
    const py = s.pos.y ?? 0;
    if (s.kind === 'speedcam') {
      // 龙门：跨路（横杆沿法线方向，长 14m），两根立柱高 6m
      const nx = s.tan.z, nz = -s.tan.x;
      for (const side of [-1, 1]) posts.push([s.pos.x + nx * side * 7, py + 3, s.pos.z + nz * side * 7, .35, 6, .35, Math.atan2(s.tan.x, s.tan.z)]);
      bars.push([s.pos.x, py + 5.8, s.pos.z, .3, .3, 14, Math.atan2(nx, nz)]);
      bars.push([s.pos.x, py + 5.3, s.pos.z, .6, .5, .6]); // 相机盒
    } else {
      // 入口与出口各一根信标（沿切线 ±radius·0.8 处路侧 7m）
      const nx = s.tan.z, nz = -s.tan.x;
      const list = s.kind === 'drift' ? driftPosts : jumpPosts;
      for (const along of [-0.8, 0.8]) {
        const x = s.pos.x + s.tan.x * s.radius * along + nx * 7.5;
        const z = s.pos.z + s.tan.z * s.radius * along + nz * 7.5;
        list.push([x, py + 1.6, z, .3, 3.2, .3]);
        orbs.push({ x, y: py + 3.5, z, kind: s.kind });
      }
    }
  }
  boxBatch(group, 'trick-posts', post, posts, true);
  boxBatch(group, 'trick-bars', bar, bars);
  boxBatch(group, 'trick-drift-beacons', beaconDrift, driftPosts, true);
  boxBatch(group, 'trick-jump-beacons', beaconJump, jumpPosts, true);
  // 顶端球：按类型合批
  for (const [kind, mat] of [['drift', beaconDrift], ['jump', beaconJump]]) {
    const mine = orbs.filter((o) => o.kind === kind);
    if (!mine.length) continue;
    const inst = new THREE.InstancedMesh(new THREE.SphereGeometry(.42, 10, 8), mat, mine.length);
    const m = new THREE.Matrix4();
    mine.forEach((o, i) => { m.makeTranslation(o.x, o.y, o.z); inst.setMatrixAt(i, m); });
    inst.name = `trick-${kind}-orbs`;
    group.add(inst);
  }
  scene.add(group);
  return group;
}

// 运行时状态机（每帧 check）。game 侧传入 player 与 heightAt。
export function createTrickTracker(spots, onResult) {
  // 每个点的运行时状态
  const state = new Map(spots.map((s) => [s.id, { active: false, peak: 0, score: 0, start: null }]));
  let cooldown = 0;
  return {
    state,
    /** dt 秒；返回本次结算的结果数组（可能为空）。best 为存档中的历史最佳（按 kind/id）。 */
    check(dt, player, heightAt, best, topSpeed) {
      const out = [];
      if (cooldown > 0) cooldown -= dt;
      const px = player.pos.x, pz = player.pos.z;
      for (const s of spots) {
        const st = state.get(s.id);
        const d2 = (px - s.x) ** 2 + (pz - s.z) ** 2;
        const inside = d2 <= s.radius * s.radius;
        if (s.kind === 'speedcam') {
          // 龙门 20 m 内的瞬间车速峰值；离开后结算
          if (inside) { st.active = true; st.peak = Math.max(st.peak, Math.abs(player.speed)); }
          else if (st.active) {
            st.active = false;
            if (st.peak > 1) out.push(settle('speedcam', s, st.peak, best, topSpeed, onResult));
            st.peak = 0;
          }
        } else if (s.kind === 'drift') {
          if (inside) {
            st.active = true;
            const contrib = Math.abs(player.slip) * Math.abs(player.speed) * dt;
            if (Math.abs(player.slip) > 0.08 && Math.abs(player.speed) > 4) st.score += contrib;
          } else if (st.active) {
            st.active = false;
            if (st.score > 15) out.push(settle('drift', s, st.score, best, topSpeed, onResult));
            st.score = 0;
          }
        } else if (s.kind === 'jump') {
          // 离地判定：pos.y 高于地面 > 0.35 视为腾空；落地（< 0.1）结算水平距离
          const agl = player.pos.y - heightAt(player.pos);
          if (inside && agl > 0.35) {
            if (!st.active) { st.active = true; st.start = new THREE.Vector2(px, pz); }
          } else if (st.active && agl < 0.1) {
            st.active = false;
            if (st.start) {
              const dist = Math.hypot(px - st.start.x, pz - st.start.y);
              if (dist > 1.5) out.push(settle('jump', s, dist, best, topSpeed, onResult));
            }
            st.start = null;
          }
        }
      }
      return out;
    },
  };
}

function settle(kind, spot, value, best, topSpeed, onResult) {
  const prev = best?.[kind]?.[spot.id] ?? 0; // 与 stored 同单位
  const stars = starsFor(kind, value, topSpeed);
  const stored0 = kind === 'speedcam' ? Math.round(value * 3.6) : (kind === 'drift' ? Math.round(value) : +value.toFixed(1));
  const isNew = stored0 > prev;
  // 奖励：首破该星级（存档只记最佳值；星级按最佳值算，首次达到更高星级给差额）
  const prevStars = starsFor(kind, kind === 'speedcam' ? prev / 3.6 : prev, topSpeed);
  let reward = 0;
  if (isNew && stars > prevStars) {
    reward = TRICK_REWARD[kind][stars - 1] - (prevStars ? TRICK_REWARD[kind][prevStars - 1] : 0);
  }
  // 存档与展示：speedcam 存 km/h（整数），drift 存分数（整数），jump 存米（1 位小数）
  const stored = kind === 'speedcam' ? Math.round(value * 3.6) : (kind === 'drift' ? Math.round(value) : +value.toFixed(1));
  const result = { kind, id: spot.id, name: spot.name, value: stored, stars, isNew, reward, unit: kind === 'speedcam' ? 'km/h' : (kind === 'drift' ? '分' : 'm') };
  onResult?.(result);
  return result;
}
