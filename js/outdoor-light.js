import * as THREE from 'three';
import { damp } from './steering.js';

// Project the sky's density field onto sunlit surfaces. Avoid modifying emissive
// windows, tail lights, headlights and indirect fill when a cloud passes.
const shade = `
  vec3 cloudPoint = cameraPosition - vViewPosition * mat3(viewMatrix);
  vec2 shadowUV = cloudPoint.xz * cloudField.z + cloudField.xy;
  float cloudMass = texture2D(cloudDensity, shadowUV, 2.0).r;
  float shadeAmount = smoothstep(.475, .645, cloudMass + cloudBias) * cloudField.w;
  reflectedLight.directDiffuse *= 1. - shadeAmount;
  reflectedLight.directSpecular *= 1. - shadeAmount;
  #ifdef USE_CLEARCOAT
    clearcoatSpecularDirect *= 1. - shadeAmount;
  #endif
`;

// Project nearby building boxes into the clearcoat lobe. No extra scene renders.
// The facade pattern is an approximation; sky and distant terrain still use PMREM.
const reflection = `
  if (coatState.x > 0.) {
    vec3 eye = normalize(vViewPosition);
    vec3 ray = reflect(-eye, normal) * mat3(viewMatrix);
    vec3 invRay = 1. / mix(min(ray,vec3(-.0001)),max(ray,vec3(.0001)),step(vec3(0.),ray));
    float closest = 85.;
    vec3 facade = vec3(0.);
    float fade = 0.;
    for (int i=0; i<LOCAL_BLOCKS; i++) {
      vec3 origin = blockPos[i].xyz - cloudPoint;
      vec3 span = blockSize[i] * abs(invRay);
      vec3 enter = origin * invRay - span, leave = origin * invRay + span;
      float depth = max(enter.x,max(enter.y,enter.z));
      if (blockPos[i].w > 0. && depth > 0. && depth < closest && depth < min(leave.x,min(leave.y,leave.z))) {
        closest = depth;
        fade = blockPos[i].w;
        vec3 hit = cloudPoint + depth * ray;
        vec2 room = fract(vec2((hit.x+hit.z)*.39,hit.y*.31));
        float windowBand = smoothstep(.08,.23,room.y) * (1.-smoothstep(.77,.95,room.y));
        windowBand *= smoothstep(.0,.16,min(room.x,1.-room.x));
        facade = mix(vec3(.19,.17,.15),vec3(.045,.084,.13),windowBand);
        facade = mix(facade,vec3(.34,.19,.085)*windowBand,coatState.y);
      }
    }
    float rim = pow(1. - clamp(dot(normal,eye),0.,1.),3.);
    float mask = fade * (1.-smoothstep(45.,85.,closest));
    outgoingLight = mix(outgoingLight,facade,mask*(.17+.49*rim));
    float horizon = exp(-abs(ray.y-.09)*7.) * (1.-mask);
    outgoingLight += vec3(.14,.18,.22)*horizon*(.18+rim)*(1.-coatState.y)*(.85+.4*coatState.z);
  }
`;

// Project onto the car frame, not mesh UVs (individual GLB panels have different origins).
const residue = `
  if (film.x + film.y > .001) {
    vec3 panel = (carInverse * vec4(cloudPoint, 1.)).xyz;
    vec2 uv = panel.xz + vec2(.61, .83) * panel.y;
    vec2 cell = uv * 31.;
    vec2 seed = fract(vec2(dot(floor(cell), vec2(.127,.793)), dot(floor(cell), vec2(.619,.371))));
    vec2 bead = fract(cell) - .22 - .56 * seed;
    float radius = length(bead);
    float detail = 1. - smoothstep(.18, .72, fwidth(radius));
    float drop = (1. - smoothstep(.09, .21, radius)) * detail * film.x;
    outgoingLight *= 1. - .38 * drop;
    outgoingLight += vec3(.32,.39,.45) * drop * smoothstep(-.05,.08,bead.y-bead.x) * (1.-.8*coatState.y);
    float fleck = 1. - smoothstep(.13,.38,radius);
    float dirt = 1. - smoothstep(.14,.69,panel.y - .22 * seed.x * fleck);
    outgoingLight = mix(outgoingLight, vec3(.105,.045,.018) * (1.-.75*coatState.y),
                        film.y * dirt * (.48 + .47 * fleck));
  }
`;

export function createOutdoorLight(scene, sky, world, player, mobile) {
  const blocks = mobile ? 2 : 4;
  const positions = Array.from({length:blocks}, () => new THREE.Vector4());
  const sizes = Array.from({length:blocks}, () => new THREE.Vector3());
  const distances = new Float32Array(blocks);
  const field = new THREE.Vector4(), coat = new THREE.Vector3();
  const shared = {
    cloudDensity: sky.density, cloudField: { value: field }, cloudBias: { value: 0 },
  };
  const local = { carInverse:{value:new THREE.Matrix4()}, film:{value:new THREE.Vector2()}, blockPos:{value:positions}, blockSize:{value:sizes}, coatState:{value:coat} };
  const installed = new WeakSet();
  function install(mat, paint = false) {
    if (!mat?.isMeshStandardMaterial || installed.has(mat)) return;
    installed.add(mat);
    const prior = mat.onBeforeCompile, key = mat.customProgramCacheKey();
    mat.customProgramCacheKey = () => `${key}:cloud-v1:${paint ? blocks : 0}`;
    mat.onBeforeCompile = function(shader, renderer) {
      prior.call(this, shader, renderer);
      Object.assign(shader.uniforms, shared);
      if (paint) Object.assign(shader.uniforms, local);
      shader.fragmentShader = `uniform sampler2D cloudDensity;
        uniform vec4 cloudField; uniform float cloudBias;
        ${paint ? `#define LOCAL_BLOCKS ${blocks}
          uniform vec4 blockPos[LOCAL_BLOCKS]; uniform vec3 blockSize[LOCAL_BLOCKS]; uniform vec3 coatState; uniform mat4 carInverse; uniform vec2 film;` : ''}
        ` + shader.fragmentShader.replace('#include <lights_fragment_end>', `#include <lights_fragment_end>\n${shade}`);
      if (paint) shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', reflection + residue + '\n#include <opaque_fragment>');
    };
    mat.needsUpdate = true;
  }
  scene.traverse(o => {
    const m = o.material;
    if (m?.userData?.roadSurface || m?.userData?.surfaceFinish || m?.userData?.outdoor) install(m);
  });
  // Avoid scanning the entire city on open roads or when stationary.
  const city = new THREE.Box2();
  for (const b of world.buildingVolumes) {
    city.expandByPoint(new THREE.Vector2(b.x-b.hw,b.z-b.hd));
    city.expandByPoint(new THREE.Vector2(b.x+b.hw,b.z+b.hd));
  }
  city.expandByScalar(85);
  let lastX = Infinity, lastZ = Infinity;
  function gather(p) {
    if (Math.abs(p.x-lastX)<.15 && Math.abs(p.z-lastZ)<.15) return;
    lastX=p.x; lastZ=p.z;
    distances.fill(85);
    for (let i=0;i<blocks;i++) positions[i].set(0,0,0,0);
    if (p.x<city.min.x || p.x>city.max.x || p.z<city.min.y || p.z>city.max.y) return;
    let next = 85;
    for (const b of world.buildingVolumes) {
      const dx = Math.max(0,Math.abs(p.x-b.x)-b.hw), dz = Math.max(0,Math.abs(p.z-b.z)-b.hd);
      const d = Math.sqrt(dx*dx + dz*dz);
      if (d >= distances[blocks-1]) { next = Math.min(next,d); continue; }
      next = distances[blocks-1];
      let i = blocks-1;
      while (i && distances[i-1] > d) {
        distances[i] = distances[i-1]; positions[i].copy(positions[i-1]); sizes[i].copy(sizes[i-1]); i--;
      }
      distances[i] = d;
      positions[i].set(b.x,b.height*.5,b.z,1);
      sizes[i].set(b.hw,b.height*.5,b.hd);
    }
    // Fade at the selection boundary as the car passes from block to block.
    for (let i=0;i<blocks;i++) {
      positions[i].w *= 1-THREE.MathUtils.smoothstep(distances[i],65,85);
      positions[i].w *= THREE.MathUtils.smoothstep(next-distances[i],0,5);
    }
  }
  let group, adaptation = 1;
  const view = new THREE.Vector3();
  return (dt, weather, camera, showroom, rain = 0) => {
    local.film.value.set(showroom ? 0 : rain, showroom ? 0 : player.mudFilm || 0);
    if (local.film.value.lengthSq() > 0) {
      player.group.updateWorldMatrix(true, false);
      local.carInverse.value.copy(player.group.matrixWorld).invert();
    }
    if (group !== player.group) {
      group = player.group;
      group.traverse(o => {
        const m = o.material;
        if (m?.userData?.finishRole === 'glass') install(m,true);
      });
      for (const m of player.paintMaterials) install(m,true);
    }
    const dir = weather.direction, night = weather.night;
    const power = showroom ? 0 : sky.conditions.value.y * (1-night);
    const shift = .079 / (dir.y+.115);
    field.set(sky.wind.value + dir.x*shift, dir.z*shift, sky.scale.value, power*.49);
    shared.cloudBias.value = .23*(sky.conditions.value.z-1);
    coat.set(showroom ? 0 : 1, night, weather.wet);
    if (showroom) { adaptation = 1; return .82; }
    gather(player.pos);
    camera.getWorldDirection(view);
    const facing = THREE.MathUtils.smoothstep(view.dot(dir),.53,.97);
    const canyon = 1-THREE.MathUtils.smoothstep(distances[0],5,42);
    const target = 1 + .14*canyon + .08*night - .135*facing*power - .055*weather.snow;
    adaptation = damp(adaptation,target,dt,target < adaptation ? 3.4 : 1.65);
    return weather.exposure * adaptation;
  };
}
