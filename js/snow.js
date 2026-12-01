// snow.js — 雪天粒子（Backlog §5）
// 与 RainSystem 平行的一套 Points：相机周围的雪幕盒、随风漂移、按强度淡入淡出。
// 预算：桌面 1200 / 手机 420 粒，单个 draw call；强度为 0 时整组隐藏、不更新顶点。
import * as THREE from 'three';

export class SnowSystem {
  constructor(scene, count = 1200) {
    this.count = count;
    this.target = 0;
    this.v = 0;
    this.area = 110;   // 雪幕盒边长（m）
    this.height = 40;  // 雪幕盒高
    this.wind = new THREE.Vector2(1.6, 0.9);
    const pos = new Float32Array(count * 3);
    const seed = new Float32Array(count); // 每片雪的相位/尺寸随机量（-1..1）
    for (let i = 0; i < count; i++) {
      pos[i * 3] = (Math.random() - 0.5) * this.area;
      pos[i * 3 + 1] = Math.random() * this.height;
      pos[i * 3 + 2] = (Math.random() - 0.5) * this.area;
      seed[i] = Math.random() * 2 - 1;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.geo = geo;
    this.seed = seed;

    // 柔边圆点贴图（Canvas，16×16），加色混合让雪在暗背景下也可见
    const cv = document.createElement('canvas');
    cv.width = cv.height = 16;
    const ctx = cv.getContext('2d');
    const g = ctx.createRadialGradient(8, 8, 0, 8, 8, 8);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.55, 'rgba(255,255,255,0.75)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 16, 16);
    this.map = new THREE.CanvasTexture(cv);

    this.mat = new THREE.PointsMaterial({
      color: 0xf4f7fb, size: 0.34, sizeAttenuation: true, map: this.map,
      transparent: true, opacity: 0, depthWrite: false, alphaTest: 0.02,
    });
    this.points = new THREE.Points(geo, this.mat);
    this.points.frustumCulled = false;
    this.points.visible = false;
    this.points.renderOrder = 2;
    scene.add(this.points);
  }

  setIntensity(v) { this.target = THREE.MathUtils.clamp(v, 0, 1); }

  update(dt, cam) {
    this.v += (this.target - this.v) * Math.min(1, dt * 0.9);
    const op = this.v * 0.85;
    this.mat.opacity = op;
    this.points.visible = op > 0.01;
    if (!this.points.visible) return;
    const p = this.geo.attributes.position.array;
    const half = this.area / 2, H = this.height;
    const fall = (2.4 + this.v * 1.6) * dt;  // 雪比雨慢得多
    const sway = dt * 1.3;
    for (let i = 0; i < this.count; i++) {
      const k = i * 3;
      const s = this.seed[i];
      p[k + 1] -= fall * (0.75 + 0.5 * (s + 1) * 0.5);
      p[k] += (this.wind.x + Math.sin(i * 1.7) * 0.6) * dt;
      p[k + 2] += (this.wind.y + Math.cos(i * 2.3) * 0.6) * dt;
      if (p[k + 1] < cam.y - 6) {
        const ny = cam.y + H - 4;
        p[k] = cam.x + (Math.random() - 0.5) * this.area;
        p[k + 1] = ny;
        p[k + 2] = cam.z + (Math.random() - 0.5) * this.area;
        continue;
      }
      const wrap = (v, c) => {
        const d = v - c;
        if (d > half) return v - this.area;
        if (d < -half) return v + this.area;
        return v;
      };
      p[k] = wrap(p[k], cam.x);
      p[k + 2] = wrap(p[k + 2], cam.z);
    }
    this.geo.attributes.position.needsUpdate = true;
  }

  dispose() {
    this.geo.dispose();
    this.mat.dispose();
    this.map.dispose();
    this.points.removeFromParent();
  }
}
