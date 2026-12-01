import * as THREE from 'three';

export const DECALS = [
  { id: 'stripe', label: '赛车条纹', price: 90 },
  { id: 'number', label: '07 号码', price: 130 },
  { id: 'chevron', label: '霓虹箭纹', price: 160 },
];

const textures = new Map();
function decalMaterial(id) {
  if (textures.has(id)) return textures.get(id);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = id === 'chevron' ? '#7bfff0' : '#eff5ff';
  if (id === 'stripe') {
    ctx.fillRect(37, 0, 19, 128);
    ctx.fillRect(72, 0, 19, 128);
  } else if (id === 'number') {
    ctx.beginPath(); ctx.arc(64, 64, 52, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#131e32'; ctx.font = '900 60px monospace';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('07', 64, 66);
  } else {
    for (const y of [12, 48, 84]) {
      ctx.beginPath(); ctx.moveTo(18, y + 22); ctx.lineTo(64, y);
      ctx.lineTo(110, y + 22); ctx.lineTo(110, y + 38);
      ctx.lineTo(64, y + 16); ctx.lineTo(18, y + 38); ctx.closePath(); ctx.fill();
    }
  }
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.MeshStandardMaterial({ map, transparent: true, alphaTest: 0.25, roughness: 0.42,
    polygonOffset: true, polygonOffsetFactor: -2 });
  textures.set(id, mat);
  return mat;
}

const vec = new THREE.Vector3();
const ray = new THREE.Raycaster();
export function replaceDecal(group, id) {
  const previous = group.getObjectByName('player-decal');
  if (previous?.userData.decalId === id) return previous;
  previous?.removeFromParent();
  previous?.geometry.dispose();
  if (!DECALS.some((decal) => decal.id === id)) return null;
  // Project a small UV grid onto the actual hood so the sticker follows each model.
  group.updateWorldMatrix(true, true);
  const bounds = new THREE.Box3().setFromObject(group);
  const origin = group.getWorldPosition(new THREE.Vector3());
  const up = new THREE.Vector3(0, 1, 0).transformDirection(group.matrixWorld);
  const n = 12, positions = [], uvs = [], idx = [], hits = [];
  const width = 0.78, length = id === 'stripe' ? 1.18 : 0.67;
  const z = id === 'stripe' ? 1.36 : 1.29;
  for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) {
    const u = i / n, v = j / n;
    vec.set((u - 0.5) * width, 4 + bounds.max.y - origin.y, z + (0.5 - v) * length);
    ray.set(group.localToWorld(vec), up.clone().negate());
    const hit = ray.intersectObject(group, true).find((h) => h.object.visible && h.object.isMesh);
    if (hit) group.worldToLocal(vec.copy(hit.point));
    positions.push(vec.x, vec.y + 0.009, vec.z);
    uvs.push(u, v); hits.push(!!hit);
  }
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const a = j * (n + 1) + i, b = a + 1, c = a + n + 1, d = c + 1;
    if (hits[a] && hits[b] && hits[c]) idx.push(a, b, c);
    if (hits[b] && hits[d] && hits[c]) idx.push(b, d, c);
  }
  if (!idx.length) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(idx); geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, decalMaterial(id));
  mesh.name = 'player-decal'; mesh.userData.decalId = id;
  group.add(mesh);
  return mesh;
}
