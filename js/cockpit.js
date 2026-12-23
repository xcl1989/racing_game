// A single driver-side rig for the normalized car axes: +Z forward, +Y up, +X driver left.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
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
    emissive: 0x363e49, emissiveIntensity: .21, fog: false });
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
  const pad = (list, color, x, y, z, w, h, d, r, angle = 0) =>
    part(list, new RoundedBoxGeometry(w, h, d, 2, r).rotateZ(angle), color, x, y, z);
  const ring = (list, color, x, y, z, radius, tube, arc = Math.PI * 2, start = 0) =>
    part(list, new THREE.TorusGeometry(radius, tube, 10, 64, arc).rotateZ(start), color, x,y,z);
  const driver = .36;
  const hide = 0x242934, ink = 0x0b1017, alloy = 0xb5bec6;
  // Sweep the fascia toward the driver at either end, including its stitched edge.
  function fascia(color, y, z, h, d, radius) {
    const geo = new THREE.BoxGeometry(1.89,h,d,40,6,6);
    const pos = geo.attributes.position;
    for (let i=0;i<pos.count;i++) {
      const x = pos.getX(i);
      const y0 = pos.getY(i), z0 = pos.getZ(i);
      const dy = Math.sign(y0)*Math.max(0,Math.abs(y0)-h/2+radius);
      const dz = Math.sign(z0)*Math.max(0,Math.abs(z0)-d/2+radius);
      const k = radius / Math.max(radius, Math.hypot(dy,dz)) - 1;
      pos.setXYZ(i,x,y0+dy*k+.037*x*x,z0+dz*k-.13*x*x);
    }
    geo.computeVertexNormals();
    return part(parts,geo,color,0,y,z);
  }
  fascia(hide,-.467,.97,.31,.57,.064);
  fascia(0x394150,-.378,.935,.105,.59,.044);
  fascia(ink,-.429,.676,.094,.11,.024);
  fascia(alloy,-.391,.64,.009,.037,.004);
  trim.push(fascia(0xffffff,-.399,.638,.006,.03,.003));
  fascia(0x48515b,-.502,.71,.09,.19,.028);
  for (let i=-59;i<=59;i++) {
    const x = i*.015;
    part(parts,new THREE.BoxGeometry(.009,.002,.003),0xabb1af,x,-.369+.037*x*x,.639-.13*x*x);
  }
  // Recessed cluster hood, satellite turbine vents and metal bezels.
  pad(parts,hide,driver,-.299,.792,.53,.194,.24,.068);
  pad(parts,ink,driver,-.293,.704,.484,.164,.076,.036);
  for (const x of [.732,-.032,-.255]) {
    const z = .632-.13*x*x;
    const y = -.366+.037*x*x;
    part(parts,new THREE.CylinderGeometry(.068,.068,.066,36).rotateX(Math.PI/2),ink,x,y,z+.003);
    ring(parts,alloy,x,y,z-.032,.066,.004);
    trim.push(ring(parts,0xffffff,x,y,z-.033,.057,.002));
    for(let i=0;i<9;i++) {
      const a = i*Math.PI*2/9;
      part(parts,new THREE.BoxGeometry(.041,.005,.013).rotateZ(a+.39),0x626e7a,
        x+.035*Math.cos(a),y+.035*Math.sin(a),z-.034);
    }
    ring(parts,alloy,x,y,z-.043,.019,.003);
  }
  for (const side of [-1,1]) {
    const pillar = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0,1,0),
      new THREE.Vector3(-side*.16,.87,-.72).normalize());
    part(parts,new RoundedBoxGeometry(.068,1.19,.095,2,.025),hide,side*.845,.052,.89,pillar);
    part(parts,new RoundedBoxGeometry(.016,1.19,.048,2,.007),0x606a76,side*.814,.052,.881,pillar);
    pad(parts,hide,side*.947,-.508,.66,.12,.35,1.1,.046);
    pad(parts,ink,side*.924,-.344,.66,.099,.047,1.12,.02);
  }
  pad(parts,hide,0,.5,.54,1.63,.098,.13,.04);

  const wheelParts = [];
  // Flat-bottom leather rim with an index stripe and a stitched inner lip.
  for (const geo of [ring(wheelParts,0x464b52,0,0,0,.159,.019),
    ring(wheelParts,0x969da5,0,0,-.013,.147,.0013)]) {
    const pos = geo.attributes.position;
    for(let i=0;i<pos.count;i++) if(pos.getY(i)<-.117) pos.setY(i,-.117+(pos.getY(i)+.117)*.53);
  }
  ring(wheelParts,0xffbd41,0,0,0,.159,.020,.092,Math.PI/2-.046);
  for (const side of [-1,1]) {
    pad(parts,alloy,driver+side*.128,-.331,.624,.024,.081,.012,.006,side*.15);
    pad(wheelParts,ink,side*.143,.014,0,.053,.091,.042,.019,-side*.21);
    pad(wheelParts,alloy,side*.095,-.015,0,.117,.043,.021,.009,side*.19);
    pad(wheelParts,ink,side*.101,-.011,-.012,.075,.036,.017,.008,side*.19);
    pad(wheelParts,alloy,side*.04,-.086,0,.017,.115,.02,.008,side*.39);
    for(const i of [-1,0,1]) pad(wheelParts,i===0?alloy:0x65717c,side*(.1+i*.014),-.011+i*.003,-.022,.008,.012,.004,.002);
    ring(wheelParts,alloy,side*.077,-.044,-.02,.012,.002);
    part(wheelParts,new THREE.CylinderGeometry(.011,.011,.012,20).rotateX(Math.PI/2),
      side>0?0xe23323:0x414951,side*.077,-.044,-.021);
  }
  pad(wheelParts,0x292f38,0,-.027,-.012,.142,.1,.048,.024);
  ring(wheelParts,alloy,0,-.022,-.037,.026,.002);
  for (let i=-1;i<=1;i++) pad(wheelParts,0xffbc45,i*.009,-.022,-.038,.005,.022,.003,.001,.43);
  const wheel = new THREE.Mesh(mergeGeometries(wheelParts), chassis);
  wheel.name = 'cockpit-steering-wheel';
  wheel.position.set(driver, -.316, .583);
  const steeringColumn = new THREE.Group();
  steeringColumn.position.copy(wheel.position);
  steeringColumn.rotation.x = .07;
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
  canvas.width = 512; canvas.height = 160;
  const ctx = canvas.getContext('2d');
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  // The car looks +Z; the instrument front faces -Z so the lettering is not mirrored.
  const cluster = new THREE.Mesh(new THREE.PlaneGeometry(.448, .14).rotateY(Math.PI),
    new THREE.MeshBasicMaterial({ map: texture, fog: false, toneMapped: false }));
  cluster.name = 'cockpit-instruments';
  cluster.position.set(driver, -.284, .659);
  group.add(cluster);

  const eye = new THREE.Vector3();
  const ray = new THREE.Vector3();
  const headQuat = new THREE.Quaternion();
  const headEuler = new THREE.Euler(0, 0, 0, 'YXZ');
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
    const bg = ctx.createLinearGradient(0,0,0,160);
    bg.addColorStop(0,'#233345'); bg.addColorStop(.6,'#060a11'); bg.addColorStop(1,'#101825');
    ctx.fillStyle = bg; ctx.fillRect(0,0,512,160);
    const level = Math.min(1,speed / 300);
    ctx.textAlign = 'center';
    for (const side of [-1,1]) {
      ctx.save(); ctx.translate(256+side*105,72); ctx.scale(.68,.68);
      if (layout === 'tach') {
        for (let i=0;i<=36;i++) {
          const angle = 2.35+i*.131;
          ctx.save(); ctx.rotate(angle);
          ctx.fillStyle = i>30 ? '#ff5944' : i%3 ? '#788fa8' : '#eefaff';
          ctx.fillRect(51,0,i%3 ? 6:13,i%3 ? 2:4); ctx.restore();
        }
        ctx.rotate(2.35+level*4.71);ctx.fillStyle='#ff4a2c';ctx.fillRect(-6,-2,60,5);
      } else {
        for (let i=0;i<13;i++) {
          ctx.fillStyle = i/13 < level ? accent : '#446078';
          const height = layout === 'wide' ? 14+4*i : 29;
          ctx.fillRect(side*(i*8-52),-height/2,6,height);
        }
      }
      ctx.restore();
    }
    ctx.fillStyle = '#f4fbff'; ctx.font = 'italic 800 66px Arial'; ctx.fillText(speed,256,88);
    ctx.fillStyle = accent; ctx.font = 'bold 22px Arial'; ctx.fillText('KM/H',256,113);
    texture.needsUpdate = true;
  }
  return {
    hide() { group.removeFromParent(); },
    frame(scene, player, goal, target, lookYaw, lookPitch, reduceMotion = false) {
      if (id !== player.spec.id) setProfile(player.spec.id);
      if (!group.parent) scene.add(group);
      const [height, seatZ, width] = profile;
      const pose = player.group.quaternion;
      // P44: keep driver eye anchored to cabin profile while stabilizing horizon gaze;
      // reduced-motion zeroes camera pitch/roll coupling cleanly.
      const gazePitch = reduceMotion ? 0 : (player.bodyPitch || 0) * 0.38;
      const gazeRoll = reduceMotion ? 0 : (player.bodyRoll || 0) * 0.22;
      headEuler.set(gazePitch, player.yaw + (player.driftYaw || 0), 0, 'YXZ');
      headQuat.setFromEuler(headEuler);
      eye.set(driver * width, height, seatZ).applyQuaternion(pose).add(player.pos);
      group.position.copy(eye).sub(ray.set(driver * width, 0, 0).applyQuaternion(pose));
      group.quaternion.copy(reduceMotion ? headQuat : pose);
      goal.copy(eye);
      const yaw = THREE.MathUtils.clamp(lookYaw, -.52, .52);
      const pitch = THREE.MathUtils.clamp(lookPitch, -.22, .30) - .055;
      ray.set(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
      target.copy(eye).addScaledVector(ray.applyQuaternion(headQuat), 16);
      wheel.rotation.z = player.steerSm * 1.15;
      const speed = Math.round(Math.abs(player.speed) * 3.6);
      if (speed !== lastSpeed) { drawCluster(speed); lastSpeed = speed; }
      return gazeRoll;
    },
  };
}
