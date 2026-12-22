import * as THREE from 'three';
import { createHeadlightCones } from './volumetrics.js';

export function createNightDriving(scene, heightAt, skyField = null, mobile = false) {
  const dim = new THREE.MeshBasicMaterial({ color: 0xa6caff, transparent: true, depthWrite: false,
    blending: THREE.AdditiveBlending, side: THREE.DoubleSide, opacity: 0 });
  const n = 10, width = 5;
  const positions = new Float32Array((n + 1) * width * 3);
  const colors = new Float32Array(positions.length), index = [];
  for (let i = 0; i <= n; i++) for (let j = 0; j < width; j++) {
    const alpha = Math.sin(Math.PI * j / (width - 1)) ** 2 * Math.sin(Math.PI * i / n) ** 1.35;
    colors.fill(alpha, (i * width + j) * 3, (i * width + j) * 3 + 3);
    if (i && j) {
      const k = i * width + j;
      index.push(k - width - 1, k - width, k, k - width - 1, k, k - 1);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  dim.vertexColors = true;
  geo.setIndex(index);
  const beam = new THREE.Mesh(geo, dim);
  beam.name = 'player-headlight-ground'; beam.visible = false; beam.frustumCulled = false;
  beam.userData.skipGBuffer = true;
  scene.add(beam);
  const cones = createHeadlightCones(skyField, mobile);
  scene.add(cones.mesh);
  let lights, conesAllowed = true;
  const probe = new THREE.Vector3();
  return {
    setConesEnabled(v) { conesAllowed = Boolean(v); },
    update(player, strength, high, enabled, air = 0, cockpit = false) {
      const on = enabled && strength > 0.025;
      beam.visible = on;
      const showCones = on && conesAllowed;
      cones.mesh.visible = showCones;
      if (on && high && !lights) {
        lights = [-1, 1].map(() => new THREE.SpotLight(0xcee0ff, 0, 40, Math.PI / 9, 0.66, 2));
        lights.forEach((light) => scene.add(light, light.target));
      }
      const { x, y, z } = player.pos, fx = Math.sin(player.yaw), fz = Math.cos(player.yaw);
      lights?.forEach((light, i) => {
        const side = i ? 0.72 : -0.72;
        light.visible = on && high;
        light.intensity = 98 * strength;
        light.position.set(x + fx * 1.98 + fz * side, y + 0.62, z + fz * 1.98 - fx * side);
        light.target.position.set(x + fx * 21 + fz * side, y - 0.38, z + fz * 21 - fx * side);
      });
      if (showCones) {
        cones.mesh.position.set(x, y, z);
        cones.mesh.rotation.set(
          player.group?.rotation.x || 0,
          player.yaw + (player.driftYaw || 0),
          player.group?.rotation.z || 0,
        );
        const airClamped = THREE.MathUtils.clamp(air, 0, 1.4);
        cones.uniforms.uAir.value = airClamped;
        cones.uniforms.uCockpit.value = cockpit ? 1 : 0;
        // 晴夜保持柔和空气感；雨雾雪天增强散射；手机因地面光斑更亮略收，驾驶舱防眩光
        cones.uniforms.uGain.value = strength * (0.095 + 0.115 * airClamped) * (high ? 1 : 0.72) * (cockpit ? 0.58 : 1);
      } else {
        cones.uniforms.uGain.value = 0;
      }
      if (!on) return;
      dim.opacity = strength * (high ? 0.18 : 0.46);
      for (let i = 0, k = 0; i <= n; i++) for (let j = 0; j < width; j++, k += 3) {
        const d = 2 + 3.1 * i, side = (j / (width - 1) - 0.5) * (2.2 + d * 0.44);
        probe.set(x + fx * d + fz * side, y, z + fz * d - fx * side);
        const floor = heightAt(probe);
        positions[k] = probe.x; positions[k + 1] = floor + 0.065; positions[k + 2] = probe.z;
      }
      geo.attributes.position.needsUpdate = true;
    },
    debug() {
      return {
        beam: beam.visible,
        spots: lights?.filter((l) => l.visible).length ?? 0,
        cones: cones.mesh.visible,
        coneGain: cones.uniforms.uGain.value,
      };
    },
  };
}
