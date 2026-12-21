import * as THREE from 'three';

// A neutral texel keeps the procedural layer usable during loading or offline.
const scans = new Map();
export function scan(name) {
  if (!scans.has(name)) {
    const base = new THREE.DataTexture(new Uint8Array([128,128,128,255]), 1, 1);
    base.needsUpdate = true;
    const slot = { value: base };
    scans.set(name, slot);
    new THREE.TextureLoader().load(new URL(`../models/surfaces/${name}.jpg`, import.meta.url).href, map => {
      map.wrapS = map.wrapT = THREE.RepeatWrapping;
      map.anisotropy = 4;
      slot.value = map;
      base.dispose();
    }, undefined, () => console.warn('Missing surface scan:', name));
  }
  return scans.get(name);
}

// Weights follow the slope rather than the mesh UV seam between world tiles.
export const hillside = `
  vec2 meadowUV = vFinishPos.xz / 4.8;
  vec3 meadow = texture2D(meadowScan, meadowUV).rgb;
  vec3 scree = texture2D(screeScan, vFinishPos.xz / 3.2).rgb;
  vec3 axis = pow(abs(vFinishNormal), vec3(4.));
  axis /= max(.001, axis.x + axis.y + axis.z);
  vec3 crag = vFinishPos / vec3(16., 9., 16.);
  crag.y += .19 * crag.x - .12 * crag.z;
  vec3 granite = texture2D(cliffScan, crag.zy).rgb * axis.x
               + texture2D(cliffScan, crag.xz).rgb * axis.y
               + texture2D(cliffScan, crag.xy).rgb * axis.z;
  float erosion = (finishPatch.g - .5)*.74 + (granite.g - .5)*.39;
  float rock = smoothstep(3., 20., vFinishPos.y) * smoothstep(.21, .48,
      length(vFinishNormal.xz)*1.52 + vFinishPos.y*.0026 + erosion);
  float soil = smoothstep(.49,.73, finishPatch.r + .27*(scree.g-meadow.g) + rock*.17);
  vec3 turf = diffuseColor.rgb * vec3(.89, .98, .79) * (.28 + meadow.r * 1.44);
  vec3 dust = mix(vec3(.083,.053,.03), vec3(.30,.226,.128), scree.r);
  vec3 shale = mix(vec3(.032,.04,.047), vec3(.32,.287,.239), granite.r);
  diffuseColor.rgb = mix(mix(turf,dust,soil*.78), shale, rock);
  vec3 strata = mix(mix(meadow,scree,soil),granite,rock);
  float reliefHeight = (strata.g-.5) * (1. + rock*4.) + finishSample.a*.27;
`;

export const officeNight = { value: 0 };
export function streetFront(material, glass) {
  material.userData.outdoor = true;
  material.customProgramCacheKey = () => 'street-front:' + glass;
  material.onBeforeCompile = shader => {
    shader.uniforms.officeNight = officeNight;
    shader.uniforms.wallScan = scan('concrete_wall_004');
    shader.vertexShader = 'varying vec3 facadePos; varying float towerSeed;\n' + shader.vertexShader.replace('#include <project_vertex>',
      `#include <project_vertex>
       towerSeed = fract(dot(instanceMatrix[3].xz,vec2(.071,.093)));
       facadePos = (modelMatrix * instanceMatrix * vec4(transformed, 1.)).xyz;`);
    shader.fragmentShader = 'uniform float officeNight; varying vec3 facadePos; varying float towerSeed; uniform sampler2D wallScan;\n' + shader.fragmentShader.replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
      vec2 wallUV = vec2(facadePos.x + facadePos.z, facadePos.y);
      float weathering = texture2D(wallScan,wallUV/5.).r - .5;
      float pane = 1. - smoothstep(.58,.8,texelRoughness.g);
      float baseShade = smoothstep(0., 12., facadePos.y);
      float joint = 1. - smoothstep(.015,.015 + fwidth(wallUV.x),abs(fract(wallUV.x/4.)-.5)*4.);
      float reflection = smoothstep(.18,.91,fract(wallUV.y/3.2));
      vec3 glazing = mix(vec3(.43,.61,.76),vec3(1.,1.19,1.32),reflection);
      diffuseColor.rgb *= mix(vec3(1. + weathering*.66 - joint*.32), glazing, pane);
      diffuseColor.rgb *= mix(.54,1.,baseShade);
      vec2 roomUV = vMapUv * ${glass ? 'vec2(6.,3.)' : 'vec2(8.,4.)'};
      vec2 cell = floor(roomUV);
      float suite = fract(52.982 * fract(dot(cell,vec2(.06711,.005837)) + towerSeed + .19*cell.y*cell.x));
      float blinds = smoothstep(.13,.19,fract(roomUV.y)) * (1.-smoothstep(.73,.89,fract(roomUV.y)));
      float detail = 1.-smoothstep(.15,.9,length(fwidth(roomUV)));
      float shade = mix(.55,mix(.16,1.,blinds),detail);
      vec3 gaze = normalize(cameraPosition-facadePos);
      float skyBand = smoothstep(.05,.62,-gaze.y + .14*sin(8.*(gaze.x+gaze.z)));
      diffuseColor.rgb += pane*(1.-officeNight)*skyBand*vec3(.045,.086,.135);
      float lit = mix(.09,smoothstep(.61,.79,suite)*shade,detail)*pane*baseShade;
      totalEmissiveRadiance += mix(vec3(.43,.23,.095),vec3(.15,.27,.39),step(.93,suite))*lit*officeNight;
      roughnessFactor = mix(roughnessFactor, ${glass ? '.19' : '.26'}, pane);
    `);
  };
  return material;
}
