import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

// Independent indoor scene with a fixed reflection probe, built once at startup.
export function createShowroom(pmrem) {
  const showroomScene = new THREE.Scene();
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

  const studioProbe = new RoomEnvironment();
  const showroomEnv = pmrem.fromScene(studioProbe, 0.04);
  studioProbe.traverse((object) => {
    object.geometry?.dispose();
    object.material?.dispose();
  });
  showroomScene.environment = showroomEnv.texture;

  return showroomScene;
}
