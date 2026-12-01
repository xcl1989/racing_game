// A single driver-side rig for the normalized car axes: +Z forward, +Y up, +X driver left.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// Eye height/fore-aft position, cabin width/height/depth, trim, and instrument layout.
const profiles = {
  ferrari:   [1.06, -.28, .95, .94, .94, '#c85c49', 'tach'],
  tesla:     [1.22, -.31, 1.03, 1.02, 1.06, '#a5adba', 'screen'],
  porsche:   [1.09, -.24, .93, .96, .92, '#d3a651', 'tach'],
  su7:       [1.18, -.29, 1.00, 1.00, 1.04, '#74bfc9', 'screen'],
  g63:       [1.61, -.22, 1.07, 1.15, 1.07, '#a1acb5', 'wide'],
  concept:   [1.00, -.36, 1.05, .88, .96, '#6ed2de', 'wide'],
  m4:        [1.20, -.24, 1.02, 1.02, 1.01, '#779edc', 'wide'],
  m2g87:     [1.19, -.22, .98, 1.01, .98, '#c98758', 'wide'],
  jeep392:   [1.62, -.18, 1.04, 1.18, .94, '#639abd', 'tach'],
  yu7:       [1.40, -.31, 1.05, 1.09, 1.08, '#83bd9f', 'screen'],
  su7ultra:  [1.16, -.31, 1.00, .98, 1.04, '#cbb758', 'screen'],
};

export function createCockpit() {
  const group = new THREE.Group();
  group.name = 'player-cockpit';
  const parts = [], trim = [];
  const paint = new THREE.Color();
  const chassis = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .76,
    emissive: 0x363e49, emissiveIntensity: .15, fog: false });
  function part(list, geometry, color, x, y, z, rotation) {
    const geo = geometry.index ? geometry.toNonIndexed() : geometry;
    if (geo !== geometry) geometry.dispose();
    geo.deleteAttribute('uv');
    if (rotation) geo.applyQuaternion(rotation);
    geo.translate(x, y, z);
    const colors = new Float32Array(geo.attributes.position.count * 3);
    paint.set(color);
    for (let i = 0; i < colors.length; i += 3) paint.toArray(colors, i);
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    list.push(geo);
    return geo;
  }
  const box = (list, color, x, y, z, w, h, d) => part(list, new THREE.BoxGeometry(w, h, d), color, x, y, z);
  function beam(color, from, to, width, depth, accent = false) {
    const a = new THREE.Vector3(...from), b = new THREE.Vector3(...to);
    const delta = b.clone().sub(a);
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), delta.clone().normalize());
    const mid = a.add(b).multiplyScalar(.5);
    const geo = part(parts, new THREE.BoxGeometry(width, delta.length(), depth), color, mid.x, mid.y, mid.z, q);
    if (accent) trim.push(geo);
  }
  const driver = .36;
  // Crash pad, instrument binnacle and console. Open windshield: no translucent pass.
  box(parts, 0x282d35, 0, -.44, .94, 1.82, .28, .57);
  box(parts, 0x343943, 0, -.337, .96, 1.80, .09, .56);
  box(parts, 0x191d24, driver, -.289, .877, .39, .128, .16);
  box(parts, 0x242933, -.105, -.475, .757, .30, .37, .20);
  box(parts, 0x121820, driver, -.378, .79, .15, .15, .29);
  for (const x of [-.61, -.31, .69]) {
    box(parts, 0x11151a, x, -.386, .644, .185, .069, .045);
    for (const y of [-.404, -.385, -.366]) box(parts, 0x474e55, x, y, .618, .15, .005, .007);
  }
  beam(0xffffff, [-.879, -.353, .652], [.879, -.353, .652], .011, .01, true);
  for (const s of [-1, 1]) {
    beam(0x272b34, [s * .875, -.35, 1.20], [s * .745, .49, .57], .081, .085);
    beam(0x333840, [s * .875, -.35, 1.20], [s * .895, -.38, .25], .079, .105);
    box(parts, 0x232832, s * .936, -.51, .64, .085, .29, .93);
  }
  beam(0x242831, [-.759, .49, .57], [.759, .49, .57], .094, .12);

  const wheelParts = [];
  part(wheelParts, new THREE.TorusGeometry(.152, .020, 8, 40), 0x32363d, 0, 0, 0);
  for (const x of [-.073, .073]) box(wheelParts, 0x636a74, x, -.012, .001, .137, .042, .028);
  box(wheelParts, 0x555d67, 0, -.085, 0, .049, .137, .029);
  part(wheelParts, new THREE.CylinderGeometry(.069, .078, .037, 12).rotateX(Math.PI / 2),
    0x242931, 0, 0, -.005);
  const wheel = new THREE.Mesh(mergeGeometries(wheelParts), chassis);
  wheel.name = 'cockpit-steering-wheel';
  wheel.position.set(driver, -.333, .638);
  const steeringColumn = new THREE.Group();
  steeringColumn.position.copy(wheel.position);
  steeringColumn.rotation.x = -.19;
  wheel.position.set(0, 0, 0);
  steeringColumn.add(wheel);
  group.add(steeringColumn);
  wheelParts.forEach((geo) => geo.dispose());

  const dash = new THREE.Mesh(mergeGeometries(parts), chassis);
  dash.name = 'cockpit-trim';
  group.add(dash);
  const colors = dash.geometry.attributes.color;
  const trimStarts = trim.map((geo) => parts.slice(0, parts.indexOf(geo))
    .reduce((sum, p) => sum + p.attributes.position.count, 0));
  parts.forEach((geo) => geo.dispose());

  const canvas = document.createElement('canvas');
  canvas.width = 384; canvas.height = 128;
  const ctx = canvas.getContext('2d');
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  // The car looks +Z; the instrument front faces -Z so the lettering is not mirrored.
  const cluster = new THREE.Mesh(new THREE.PlaneGeometry(.337, .112).rotateY(Math.PI),
    new THREE.MeshBasicMaterial({ map: texture, fog: false }));
  cluster.name = 'cockpit-instruments';
  cluster.position.set(driver, -.279, .795);
  group.add(cluster);

  const eye = new THREE.Vector3();
  const ray = new THREE.Vector3();
  let id, profile, lastSpeed = -1;
  function setProfile(next) {
    id = next;
    profile = profiles[id] ?? profiles.ferrari;
    const [, , w, h, d, accent] = profile;
    group.scale.set(w, h, d);
    paint.set(accent);
    for (let j = 0; j < trim.length; j++) {
      for (let i = 0; i < trim[j].attributes.position.count; i++) {
        colors.setXYZ(trimStarts[j] + i, paint.r, paint.g, paint.b);
      }
    }
    colors.needsUpdate = true;
    lastSpeed = -1;
  }
  function drawCluster(speed) {
    const [, , , , , accent, layout] = profile;
    ctx.fillStyle = '#0d141d'; ctx.fillRect(0, 0, 384, 128);
    ctx.strokeStyle = '#39494f'; ctx.lineWidth = 3; ctx.strokeRect(5, 5, 374, 118);
    ctx.fillStyle = '#c9e4e8'; ctx.textAlign = 'center';
    ctx.font = 'bold 66px monospace'; ctx.fillText(speed, 192, 77);
    ctx.fillStyle = accent; ctx.font = 'bold 17px monospace'; ctx.fillText('KM/H', 192, 104);
    const level = Math.min(1, speed / 250);
    if (layout === 'tach') {
      for (const x of [82, 302]) {
        ctx.lineWidth = 6;
        ctx.strokeStyle = '#48535d'; ctx.beginPath(); ctx.arc(x, 66, 32, 2.4, 7.0); ctx.stroke();
        ctx.strokeStyle = accent; ctx.beginPath(); ctx.arc(x, 66, 32, 2.4, 2.4 + 4.6 * level); ctx.stroke();
      }
    } else {
      const y = layout === 'wide' ? 34 : 96;
      for (let i = 0; i < 14; i++) {
        ctx.fillStyle = i / 14 <= level && speed ? accent : '#34424e';
        ctx.fillRect(25 + i * 7, y, 4, 9);
        ctx.fillRect(355 - i * 7, y, 4, 9);
      }
    }
    texture.needsUpdate = true;
  }
  return {
    hide() { group.removeFromParent(); },
    frame(scene, player, goal, target, lookYaw, lookPitch) {
      if (id !== player.spec.id) setProfile(player.spec.id);
      if (!group.parent) scene.add(group);
      const [height, seatZ, width] = profile;
      const pose = player.group.quaternion;
      eye.set(driver * width, height, seatZ).applyQuaternion(pose).add(player.pos);
      group.position.copy(eye).sub(ray.set(driver * width, 0, 0).applyQuaternion(pose));
      group.quaternion.copy(pose);
      goal.copy(eye);
      const yaw = THREE.MathUtils.clamp(lookYaw, -.52, .52);
      const pitch = THREE.MathUtils.clamp(lookPitch, -.22, .30) - .055;
      ray.set(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
      target.copy(eye).addScaledVector(ray.applyQuaternion(pose), 16);
      wheel.rotation.z = player.steerSm * 1.15;
      const speed = Math.round(Math.abs(player.speed) * 3.6);
      if (speed !== lastSpeed) { drawCluster(speed); lastSpeed = speed; }
    },
  };
}
