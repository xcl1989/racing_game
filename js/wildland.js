import { visualSnow } from './roads.js';
import * as THREE from 'three';

// Keep the unit footprint and bury the rim at the old cone's base.
export function massif(rich) {
  const n = rich ? 26 : 16;
  const g = new THREE.PlaneGeometry(2, 2, n, n).rotateX(-Math.PI / 2);
  const p = g.attributes.position, colors = [];
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), z = p.getZ(i);
    const ridge = z + .16*Math.sin(5*x) - .09*Math.sin(9*x + z);
    const fold = Math.abs(Math.sin(13*x + 4*z + Math.sin(8*z)));
    const erosion = .105*fold + .038*Math.sin(21*z - 13*x);
    const rim = Math.max(0, 1 - x*x - z*z);
    const h = Math.pow(rim, .84) * Math.max(0, .94 - .57*Math.abs(ridge) - erosion);
    p.setY(i, h - .5);
    const stone = THREE.MathUtils.smoothstep(h + .18 * fold, .35, .86);
    const shade = .048 + .065*h + .029*fold;
    colors.push(shade*(.55 + .45*stone), shade, shade*(.78 + .28*stone));
  }
  g.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  g.computeVertexNormals();
  return g;
}

export function windGrass(material, clock) {
  material.onBeforeCompile = shader => {
    shader.uniforms.breeze = clock;
    shader.uniforms.grassSnow = visualSnow;
    // Light both sides as a tuft rather than two upright walls.
    shader.fragmentShader = 'uniform float grassSnow;\n' + shader.fragmentShader
      .replace('#include <color_fragment>', `#include <color_fragment>
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.68,.73,.8), grassSnow * smoothstep(.22,.83,vMapUv.y));`)
      .replace('#include <normal_fragment_begin>', `#include <normal_fragment_begin>
        normal = normalize(normal * .36 + mat3(viewMatrix) * vec3(0.,1.,0.));`);
    shader.vertexShader = 'uniform float breeze;\n' + shader.vertexShader.replace('#include <project_vertex>', `
      vec3 root = instanceMatrix[3].xyz;
      float tip = uv.y * uv.y;
      float wave = sin(dot(root.xz, vec2(.42,.19)) + breeze*1.7);
      transformed.x += tip * (.09*wave + .04*sin(breeze*3.2 + root.z));
      #include <project_vertex>`);
  };
  return material;
}

// Populate existing instance buffers; no new scene batches or global RNG draws.
export function plantVerges(world, height, patches, grass, trunks, crowns, pose, clear, spots = [], sprays = null) {
  let state = 82931;
  const rand = () => (state = (Math.imul(state,1664525)+1013904223) >>> 0) / 4294967296;
  const color = new THREE.Color();
  // Three r160 initializes the entire instance color buffer to black on first use.
  for (let i=0; i<grass.count; i++) grass.setColorAt(i,color);
  const put = (mesh,x,y,z,w,h,angle) => {
    pose.position.set(x,y,z);
    pose.scale.set(w,h,w);
    pose.rotation.y = angle;
    pose.updateMatrix();
    mesh.setMatrixAt(mesh.count++,pose.matrix);
    mesh.setColorAt(mesh.count-1,color);
  };
  // Divide the budget per road so the longest loop cannot starve the others.
  for (const road of [world.mountainRoad,world.country,world.trail,world.westLake]) {
    if (!road?.samples?.length) continue;
    const alpine = road === world.mountainRoad;
    for (let i=0; i<patches; i++) {
      const s = road.samples[Math.floor((i+rand())/patches * road.samples.length)];
      const sign = rand()<.5 ? -1 : 1;
      const edge = s.w*.5 + 1.45 + rand()**2*5;
      const offset = sign*(edge + (alpine ? 10 : 14) + rand()*34);
      for (let j=0; j<5; j++) {
        const d = sign*(edge+rand()*1.9), along = rand()*7-3.5;
        const x = s.pos.x+s.side.x*d+s.tan.x*along, z = s.pos.z+s.side.z*d+s.tan.z*along;
        const y = height(x,z);
        if (y < -.18 || Math.abs(y-s.pos.y)>4 || world.onAnyRoad({x,z}) || !clear(x,z,false)) continue;
        let w = .88+rand()*1.45, h = .34+rand()*.62;
        const angle = rand()*Math.PI;
        color.setRGB(.82+rand()*.7, .7+rand()*.37, .48+rand()*.31);
        // Keep seed consumption identical so every tree retains its original pose.
        if (alpine) { h *= .71; w *= .91; color.multiplyScalar(.87); }
        else if (road === world.westLake) { h *= 1.24; w *= .75; color.r *= .76; }
        for (let k=0; k<2; k++) put(grass,x,y+.30*h,z,w,h,angle+k*Math.PI/2);
      }
      if (i % (alpine ? 3 : 8)) continue;
      for (let j=0; j<4; j++) {
        const d = offset+rand()*13-6.5, along = rand()*18-9;
        const x = s.pos.x+s.side.x*d+s.tan.x*along, z = s.pos.z+s.side.z*d+s.tan.z*along;
        const y = height(x,z);
        if (y<0 || !clear(x,z,true) || world.onAnyRoad({x,z})) continue;
        const scale = .67+rand()*1.38, shade = .65+rand()*.58;
        color.setRGB(.11,.072,.045);
        put(trunks,x,y+scale,z,scale,scale,rand()*6);
        color.setRGB(.175*shade,.285*shade,.158*shade);
        put(crowns,x,y+3.65*scale,z,(1.05+rand()*.69)*scale,5.1*scale,rand()*6);
        if (sprays && (alpine || road === world.westLake)) {
          sprays.push([x,pose.position.y,z,pose.scale.x,pose.scale.y,pose.scale.z,pose.rotation.y]);
        }
        spots.push([x, y, z, scale*2.4]);
      }
    }
  }
}

// Staggered skirts with alternating tips and gaps, in the original unit bounds.
export function pineBoughs(rich) {
  // Discrete sprigs per tier. Each sprig is a flat fan that starts at the trunk,
  // spreads outward and droops at the tip, leaving real gaps between boughs.
  const tiers = rich ? 7 : 5, perTier = rich ? 8 : 6;
  const points = [], colors = [], indices = [], uv = [];
  for (let layer=0; layer<tiers; layer++) {
    const t = (layer + .5) / tiers, radius = Math.pow(1 - t, .85), y = t - .5;
    for (let j=0; j<perTier; j++) {
      const a = (j + (layer % 2) * .5) * 2*Math.PI/perTier + layer*1.1;
      const len = radius * (.82 + .18*Math.sin(j*3.1 + layer*2.3));
      const half = Math.PI / perTier * 1.06;
      const droop = radius * (.14 + .06*((j + layer) % 3));
      const dx = Math.cos(a), dz = Math.sin(a);
      const k = points.length/3;
      // root: two points hugging the trunk; outer edge: three points forming a wide, drooping fan
      points.push(dx*radius*.10 + Math.cos(a-half)*radius*.08, y, dz*radius*.10 + Math.sin(a-half)*radius*.08,
                  dx*radius*.10 + Math.cos(a+half)*radius*.08, y, dz*radius*.10 + Math.sin(a+half)*radius*.08,
                  dx*len*.62 + Math.cos(a-half*1.25)*len*.45, y - droop*.45, dz*len*.62 + Math.sin(a-half*1.25)*len*.45,
                  dx*len*1.0, y - droop, dz*len*1.0,
                  dx*len*.62 + Math.cos(a+half*1.25)*len*.45, y - droop*.45, dz*len*.62 + Math.sin(a+half*1.25)*len*.45);
      const tone = .9 + t*.8, dark = .72 + t*.5;
      colors.push(tone,tone,tone*.82, tone,tone,tone*.82, dark,dark,dark*.8, 1.25,1.3,1.0, dark,dark,dark*.8);
      // Map each fan to the full needle card: root at the bottom centre, tip at the top.
      // Needles fill the bottom 65% of the atlas; keep the outer tips feathered.
      uv.push(.45,.05, .55,.05, .09,.34, .5,.72, .91,.34);
      indices.push(k,k+2,k+3, k,k+3,k+1, k+1,k+3,k+4);
    }
  }
  // A shaded inner whorl connects the tiers even when the needle alpha mip fades.
  const core = points.length / 3;
  for (let i = 0; i < perTier; i++) {
    const a = i * Math.PI * 2 / perTier, dx = Math.cos(a), dz = Math.sin(a);
    const radius = .39 + .07 * Math.sin(5 * a);
    points.push(dx*radius, -.48, dz*radius, dx*.035, .46, dz*.035);
    colors.push(.68,.72,.64, 1.04,1.08,.98);
    uv.push(.46,.10, .54,.17);
    const b = core + i*2, next = core + (i+1)%perTier*2;
    indices.push(b,b+1,next, next,b+1,next+1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position',new THREE.Float32BufferAttribute(points,3));
  g.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));
  g.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
  g.setIndex(indices);
  g.computeVertexNormals();
  return g;
}

// Soft root/rock grounding in a single instanced batch, mirroring the car contact map.
export function contactTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const x = c.getContext('2d');
  const g = x.createRadialGradient(64, 64, 4, 64, 64, 64);
  g.addColorStop(0, 'rgba(0,0,0,0.62)');
  g.addColorStop(0.55, 'rgba(0,0,0,0.3)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  x.fillStyle = g;
  x.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}

// Branching trunks with open, see-through crowns for trees within reach of the chase camera.
export function broadleaf(rich) {
  const trunk = new THREE.CylinderGeometry(0.13, 0.27, 2.6, 7, 3);
  const p = trunk.attributes.position;
  for (let i = 0; i < p.count; i++) p.setX(i, p.getX(i) + 0.09 * Math.sin((p.getY(i) + 1.3) * 0.9));
  trunk.computeVertexNormals();
  const limbs = [];
  for (let i = 0; i < 5; i++) {
    const a = i * 2.4 + .5, len = 1.5 + (i % 3) * .55, tilt = .55 + (i % 2) * .22;
    const g = new THREE.CylinderGeometry(0.035, 0.085, len, 5, 1);
    g.translate(0, len / 2, 0).rotateZ(tilt).rotateY(a);
    g.translate(0, 2.2, 0);
    limbs.push(g);
  }
  return { trunk, limbs };
}

// One instanced decal batch for every root and boulder; positions collected during placement.
export function grounding(scene, spots, height) {
  if (!spots.length) return null;
  const geo = new THREE.PlaneGeometry(1, 1, 2, 2).rotateX(-Math.PI / 2);
  const mat = new THREE.MeshBasicMaterial({ map: contactTexture(), transparent: true, depthWrite: false, opacity: 1 });
  const mesh = new THREE.InstancedMesh(geo, mat, spots.length);
  const pose = new THREE.Object3D(), up = new THREE.Vector3(0, 1, 0), normal = new THREE.Vector3();
  const e = 0.9; // sample offset in metres for the local slope
  for (const [i, [x, y, z, r]] of spots.entries()) {
    // Tilt the decal to the terrain so it does not sink into a slope or float above it.
    if (height) {
      const dx = (height(x + e, z) - height(x - e, z)) / (2 * e), dz = (height(x, z + e) - height(x, z - e)) / (2 * e);
      normal.set(-dx, 1, -dz).normalize();
      pose.quaternion.setFromUnitVectors(up, normal);
    }
    pose.position.set(x, y + 0.04, z);
    pose.scale.set(r, 1, r);
    pose.updateMatrix();
    mesh.setMatrixAt(i, pose.matrix);
  }
  mesh.renderOrder = 1;
  mesh.frustumCulled = false;
  scene.add(mesh);
  return mesh;
}

// Short grasses between the shoulder and taller verges, using the same instance batch.
export function plantMargins(world, height, grass, pose, budget, excluded) {
  const roads = [world.highway, world.country, world.trail, world.mountainRoad, world.westLake];
  const total = roads.reduce((sum, road) => sum + road.length, 0);
  const color = new THREE.Color();
  let seed = 29086;
  const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  for (const road of roads) {
    const count = Math.floor(budget * road.length / total);
    const samples = road.samples;
    for (let i = 0; i < count; i++) {
      const u = (i + rand()) / count * (samples.length - 1);
      const a = samples[Math.floor(u)], b = samples[Math.floor(u) + 1];
      const sign = i % 2 ? 1 : -1;
      const offset = sign * (a.w * .5 + 1.05 + rand() ** 2 * 2.5);
      const x = THREE.MathUtils.lerp(a.pos.x, b.pos.x, u % 1) + a.side.x * offset;
      const z = THREE.MathUtils.lerp(a.pos.z, b.pos.z, u % 1) + a.side.z * offset;
      const y = height(x, z);
      if (y < -.15 || Math.abs(y - a.pos.y) > 3 || excluded(x,z) || world.onAnyRoad({x,z})) continue;
      const patch = .5 + .5 * Math.sin(.32*x + .19*z + Math.sin(.26*z));
      const h = .26 + .39 * rand() + .19 * patch;
      pose.position.set(x, y + .32*h, z);
      pose.rotation.set(0, Math.atan2(a.tan.x, a.tan.z) + (rand()-.5)*1.85, 0);
      pose.scale.set(.78 + rand()*.84, h, 1);
      pose.updateMatrix();
      grass.setMatrixAt(grass.count, pose.matrix);
      grass.setColorAt(grass.count++, color.setRGB(1.17 + .43*patch, 1.08, .83 - .21*patch));
    }
  }
}

// One instanced layer shared by the two forest corridors. Keep the original
// silhouette behind the cards so distant stands never lose their canopy.
export function addPineSprays(scene, trees, map, detail, clock) {
  const xyz = [], uv = [], indices = [];
  for (let tier = 0; tier < 4; tier++) {
    const radius = .99 - .18*tier, y = -.28 + .17*tier;
    for (let j = 0; j < 7; j++) {
      const a = j*2*Math.PI/7 + tier*2.4, c = Math.cos(a), s = Math.sin(a);
      const tip = radius*(1.04 + .10*Math.sin(4*j + tier));
      const k = xyz.length/3;
      for (const v of [0,1]) for (const u of [-1,0,1]) {
        const r = v ? tip : radius*.39, w = u*radius*(v ? .56 : .23);
        xyz.push(c*r-s*w, y - v*radius*.145 + w*.067 + (1-Math.abs(u))*radius*.047, s*r+c*w);
        uv.push((u+1)*.5,v);
      }
      indices.push(k,k+1,k+3,k+3,k+1,k+4, k+1,k+2,k+4,k+4,k+2,k+5);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position',new THREE.Float32BufferAttribute(xyz,3));
  geo.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  const mat = new THREE.MeshLambertMaterial({ map, side:THREE.DoubleSide, alphaTest:.34, color:0xadc399 });
  mat.onBeforeCompile = shader => {
    // Retract into the crown well before the visibility grid drops the tile.
    shader.uniforms.forestDetail = detail;
    shader.uniforms.breeze = clock;
    shader.vertexShader = 'uniform float forestDetail, breeze;\n' + shader.vertexShader.replace('#include <begin_vertex>', `
      #include <begin_vertex>
      float nearSpray = 1. - smoothstep(32., 78., distance(cameraPosition.xz, instanceMatrix[3].xz));
      float phase = dot(instanceMatrix[3].xz,vec2(.18,.11)) + breeze*1.45;
      transformed.y += .012 * uv.y * sin(phase + position.x*2.);
      transformed.xz *= nearSpray * forestDetail;`);
  };
  const mesh = new THREE.InstancedMesh(geo,mat,trees.length);
  mesh.name = 'forest-pine-sprays';
  mesh.userData.range = [104,0];
  mesh.userData.skipGBuffer = true;
  const pose = new THREE.Object3D();
  trees.forEach(([x,y,z,w,h,d,yaw],i) => {
    pose.position.set(x,y,z); pose.scale.set(w,h,d); pose.rotation.y = yaw;
    pose.updateMatrix(); mesh.setMatrixAt(i,pose.matrix);
  });
  scene.add(mesh);
  return mesh;
}

// Short dry tussocks and taller waterside sedges share a single near-field batch.
export function addForestGrass(scene, world, track, excluded, detail, clock) {
  const xyz = [], colors = [], indices = [];
  for (let i=0; i<12; i++) {
    const a = i*2.4, c = Math.cos(a), s = Math.sin(a), k = xyz.length/3;
    const h = .58 + .4*Math.sin(i*3.7)**2, lean = .25 + .2*Math.sin(i*1.7);
    for (const [r,y,w] of [[.09,0,-.031],[.09,0,.031],[lean*.55,h*.55,-.02],[lean*.55,h*.55,.02],[lean,h,0]]) {
      xyz.push(c*r-s*w,y,s*r+c*w);
      colors.push(.44+y,.52+y*.7,.36+y*.48);
    }
    indices.push(k,k+1,k+2,k+2,k+1,k+3,k+2,k+3,k+4);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position',new THREE.Float32BufferAttribute(xyz,3));
  geo.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));
  geo.setIndex(indices); geo.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({side:THREE.DoubleSide,vertexColors:true,roughness:1});
  mat.onBeforeCompile = shader => {
    Object.assign(shader.uniforms,{forestDetail:detail,breeze:clock,grassSnow:visualSnow});
    shader.vertexShader = 'uniform float forestDetail, breeze;\n' + shader.vertexShader.replace('#include <begin_vertex>', `
      #include <begin_vertex>
      vec2 root = instanceMatrix[3].xz;
      float weight = forestDetail * (1. - smoothstep(12.,42.,distance(root,cameraPosition.xz)));
      transformed.x += .09 * position.y * position.y * sin(dot(root,vec2(.42,.19))+breeze*1.7);
      transformed *= weight;`);
    shader.fragmentShader = 'uniform float grassSnow;\n' + shader.fragmentShader.replace('#include <color_fragment>', `
      #include <color_fragment>
      diffuseColor.rgb = mix(diffuseColor.rgb,vec3(.68,.73,.8),grassSnow*.87);`).replace('#include <normal_fragment_begin>', `#include <normal_fragment_begin>
      normal = normalize(normal * .25 + mat3(viewMatrix) * vec3(0.,1.,0.));`);
  };
  const mesh = new THREE.InstancedMesh(geo,mat,2*260*3);
  mesh.name = 'forest-edge-grass'; mesh.count = 0;
  mesh.userData.range = [62,0]; mesh.userData.skipGBuffer = true;
  const pose = new THREE.Object3D(), tint = new THREE.Color();
  let seed = 46273;
  const rand = () => ((seed = (Math.imul(seed,1664525)+1013904223) >>> 0) / 4294967296);
  for (const road of [world.mountainRoad, world.westLake]) {
    const lake = road === world.westLake;
    for (let i=0; i<260; i++) {
      const p = road.samples[Math.floor((i+rand())/260*road.samples.length)];
      const offset = (rand()<.5 ? -1 : 1)*(p.w*.5 + 1.15 + rand()*2.6);
      const shade = rand();
      for (let j=0; j<3; j++) {
        const d = offset + rand()*.5-.25, t = j-1+rand()*.5;
        const x = p.pos.x+p.side.x*d+p.tan.x*t, z = p.pos.z+p.side.z*d+p.tan.z*t;
        const y = world.groundSampler(x,z);
        if (y < -.15 || Math.abs(y-p.pos.y)>2 || excluded(x,z) || track.onStrip(x,z,1)) continue;
        // Blade reach including wind is below .54 m. Also check crossing roads.
        if (world.onAnyRoad({x,z})) continue;
        let clear = true;
        for (let n=0; n<8; n++) {
          const a = n*Math.PI/4;
          if (world.onAnyRoad({x:x+.65*Math.cos(a),z:z+.65*Math.sin(a)})) { clear = false; break; }
        }
        if (!clear) continue;
        pose.position.set(x,y-.045,z); pose.rotation.y = rand()*6.28;
        const w = lake ? .68 : .96;
        pose.scale.set(w,(lake ? .73 : .39)*(.72+rand()*.52),w);
        pose.updateMatrix(); mesh.setMatrixAt(mesh.count,pose.matrix);
        tint.setHex(lake ? 0x77934c : 0xa19759).multiplyScalar(.66+shade*.52);
        mesh.setColorAt(mesh.count++,tint);
      }
    }
  }
  scene.add(mesh);
  return mesh;
}
