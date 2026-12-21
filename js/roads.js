import { scan } from './biomes.js';
import * as THREE from 'three';
import { surfaceReliefGLSL } from './surface-detail.js';

// All four surfaces are dielectrics. Dirt retains water mainly in compacted tracks.
const profiles = {
  asphalt: { darken: 0.20, wetRough: 0.48, env: 0.56, wetEnv: 0.77, variation: 0.15, edges: 1 },
  dirt: { darken: 0.44, wetRough: 0.77, env: 0.27, wetEnv: 0.29, variation: 0.22, edges: 0 },
  concrete: { darken: 0.24, wetRough: 0.68, env: 0.36, wetEnv: 0.44, variation: 0.16, edges: 0 },
  marking: { darken: 0.09, wetRough: 0.54, env: 0.48, wetEnv: 0.56, variation: 0.03, edges: 0 },
};
export const visualWetness = { value: 0 };
// Snow cover 0..1 is independent of the water film: roads whiten while keeping dark tyre tracks.
export const visualSnow = { value: 0 };
let detailTexture;

export function setRoadWet(wet) {
  visualWetness.value = THREE.MathUtils.clamp(wet, 0, 1);
}

export function setRoadSnow(snow) {
  visualSnow.value = THREE.MathUtils.clamp(snow, 0, 1);
}

export function roadDetailTexture() {
  if (detailTexture) return detailTexture;
  const size = 128, data = new Uint8Array(size * size * 4);
  // Seamless, seeded value noise; does not consume the world's random stream.
  function sample(x, y, cells, salt) {
    const ix = Math.floor(x), iy = Math.floor(y);
    const dx = x - ix, dy = y - iy;
    const sx = dx * dx * (3 - 2 * dx), sy = dy * dy * (3 - 2 * dy);
    const lattice = (a, b) => {
      let n = Math.imul((a % cells) + 1, 1597334677) ^ Math.imul((b % cells) + salt, 3812015801);
      n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
      return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
    };
    return THREE.MathUtils.lerp(
      THREE.MathUtils.lerp(lattice(ix, iy), lattice(ix + 1, iy), sx),
      THREE.MathUtils.lerp(lattice(ix, iy + 1), lattice(ix + 1, iy + 1), sx), sy);
  }
  for (let y = 0, i = 0; y < size; y++) for (let x = 0; x < size; x++, i += 4) {
    data[i] = 255 * sample(x / 16, y / 16, 8, 7);
    data[i + 1] = 255 * sample(x / 8, y / 8, 16, 17);
    data[i + 2] = 255 * sample(x / 4, y / 4, 32, 29);
    // A separate mipmapped height channel; preserve the original RGB for weather and wear masks.
    const aggregate = sample(x / 2, y / 2, 64, 49);
    data[i + 3] = 255 * (.72 * THREE.MathUtils.smoothstep(aggregate, .31, .74) + .28 * sample(x / 4, y / 4, 32, 61));
  }
  detailTexture = new THREE.DataTexture(data, size, size);
  detailTexture.wrapS = detailTexture.wrapT = THREE.RepeatWrapping;
  detailTexture.minFilter = THREE.LinearMipmapLinearFilter;
  detailTexture.magFilter = THREE.LinearFilter;
  detailTexture.generateMipmaps = true;
  detailTexture.needsUpdate = true;
  return detailTexture;
}

export function createRoadMaterial(kind, options, sidewalk = false) {
  const p = profiles[kind];
  const dirt = kind === 'dirt';
  const lanes = kind === 'asphalt' ? options.map?.userData.lanes || 0 : 0;
  const grade = dirt ? 'varying float vGrade;' : '';
  const relief = { asphalt: .012, dirt: .034, concrete: .010, marking: 0 }[kind];
  // Use the world-space
  // layer independently of texture UVs so existing lane dimensions stay fixed.
  const material = new THREE.MeshStandardMaterial({ roughness: 0.92, ...options, metalness: 0, envMapIntensity: p.env });
  material.userData.roadSurface = kind;
  material.customProgramCacheKey = () => `road-surface-v9:${kind}:${sidewalk}:${lanes}`;
  const f = (n) => n.toFixed(3);
  material.onBeforeCompile = (shader) => {
    if (relief) shader.uniforms.roadScan = scan({ asphalt: 'worn_asphalt', dirt: 'gravel_road', concrete: 'concrete_wall_004' }[kind]);
    shader.uniforms.roadWetness = visualWetness;
    shader.uniforms.roadSnow = visualSnow;
    shader.uniforms.roadDetail = { value: roadDetailTexture() };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vRoadWorld;' + grade)
      .replace('#include <project_vertex>', `#include <project_vertex>
        ${dirt ? 'vGrade = length(normal.xz);' : ''}
        vec4 roadPosition = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          roadPosition = instanceMatrix * roadPosition;
        #endif
        vRoadWorld = (modelMatrix * roadPosition).xz;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        ${grade}
        varying vec2 vRoadWorld;
        uniform float roadWetness;
        uniform float roadSnow;
        uniform sampler2D roadDetail;
        ${relief ? 'uniform sampler2D roadScan;' : ''}
        ${relief ? surfaceReliefGLSL : ''}`)
      .replace('#include <map_fragment>', `#include <map_fragment>
        ${dirt ? 'float mudFilm = 0.;' : ''}
        vec3 roadPattern = texture2D(roadDetail, vRoadWorld / 64.0).rgb;
        float roadPaint = ${kind === 'marking' ? '1.0' : '0.0'};
        float roadEdge = 0.0;
        ${kind === 'asphalt' ? `
        #ifdef USE_MAP
          // Existing asphalt atlases encode bright white/yellow paint over dark aggregate.
          roadPaint = smoothstep(0.15, 0.39, max(max(diffuseColor.r, diffuseColor.g), diffuseColor.b));
          roadEdge = smoothstep(0.43, 0.50, abs(vMapUv.x - 0.5)) * ${f(p.edges)};
        #endif` : ''}
        ${relief ? `
        vec2 roadFineUV = vRoadWorld / ${kind === 'dirt' ? '10.0' : '5.3'};
        vec4 roadFine = texture2D(roadDetail, roadFineUV);
        float roadBaseMask = 1.0 - roadPaint;
        vec3 aggregate = texture2D(roadScan, roadFineUV).rgb;
        float roadHeight = mix(roadFine.a, aggregate.g, .82);
        float roadGrain = roadHeight - .5;
        float exposure = (aggregate.r - .5) * ${kind === 'dirt' ? '1.54' : '1.12'};
        diffuseColor.rgb *= 1. + exposure * roadBaseMask;
        ${kind === 'dirt' ? `
        #ifdef USE_MAP
          // Match the existing dirt atlas tracks at .32/.68. Drain steep slopes.
          float across = abs(vMapUv.x - .5 + .026 * (roadPattern.g - .5));
          float rut = 1. - smoothstep(.016, .075, abs(across - .18) + .022 * roadGrain);
          float shoulder = smoothstep(.33, .5, across + .12 * roadGrain);
          float loose = smoothstep(.22, .40, across) + .6 * (1. - smoothstep(.02, .12, across));
          float stones = smoothstep(.51, .74, aggregate.g + .16 * (roadFine.g - .5)) * loose;
          float basin = .54 * roadPattern.r + .31 * roadFine.g + .15 * roadFine.b - .16 * roadGrain;
          mudFilm = smoothstep(.34, .89, roadWetness) * (1. - smoothstep(.035, .19, vGrade))
            * smoothstep(.48, .76, basin + .09 * rut) * (.14 + .52 * rut) * (1. - roadSnow);
          roadHeight += .25 * stones - .14 * rut;
          diffuseColor.rgb *= 1. + .21 * loose - .14 * rut;
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.26,.217,.154), stones * .35);
          diffuseColor.rgb = mix(diffuseColor.rgb,vec3(.114,.109,.04)*(.3+1.4*aggregate.r),shoulder*.82);
        #endif` : ''}
        ${lanes ? `
        // Follow the painted lane boundaries on curves, not the world axes.
        float halfRoad = abs(vMapUv.x - .5);
        float laneCenter = ${lanes === 4 ? 'halfRoad < .233 ? .126 : .357' : '.25'};
        float drift = .014 * (roadPattern.g - .5) + .005 * (roadFine.g - .5);
        float wheelDist = abs(abs(halfRoad - laneCenter + drift) - ${lanes === 4 ? '.040' : '.063'});
        float wheelWidth = ${lanes === 4 ? '.024' : '.039'};
        float laneFade = 1. - smoothstep(.008,.042,fwidth(vMapUv.x));
        float rubber = (1. - smoothstep(.003, wheelWidth, wheelDist + .006 * roadGrain))
          * roadBaseMask * laneFade * (.66 + .34 * roadPattern.r);
        float pool = smoothstep(.46,.74,roadPattern.r*.6 + roadFine.r*.24 + roadPattern.b*.16 - roadGrain*.22);
        float water = smoothstep(.24,.92,roadWetness) * (1. - roadSnow) * roadBaseMask;
        float film = water * clamp(.19 + .74*pool + .28*rubber, 0., 1.);
        diffuseColor.rgb *= 1. + roadBaseMask * .12 - rubber * .29;
        diffuseColor.rgb *= 1. - .16 * film;
        ` : ''}
        float roadMottle = roadPattern.b - .5;
        diffuseColor.rgb *= 1.0 + roadBaseMask * (roadGrain * (1.0 - roadWetness * .38) * ${kind === 'concrete' ? '.14' : '.27'} + roadMottle * .17);
        ` : ''}
        float roadDose = roadWetness * mix(0.40, 1.0, smoothstep(0.22, 0.76, roadPattern.r));
        float roadFilm = roadWetness * ${kind === 'asphalt'
          ? 'mix(0.32, 0.84, smoothstep(0.19, 0.81, dot(roadPattern, vec3(0.51, 0.33, 0.16))))'
          : 'smoothstep(0.31, 0.69, roadPattern.r * 0.68 + roadPattern.g * 0.32)'};
        ${dirt ? 'roadFilm = max(roadFilm, mudFilm); roadDose = max(roadDose, mudFilm * 1.12);' : ''}
        ${lanes ? 'roadFilm = max(roadFilm, film);' : ''}
        float roadVariation = (dot(roadPattern, vec3(0.54, 0.32, 0.14)) - 0.5) * 2.0;
        diffuseColor.rgb *= 1.0 + roadVariation * ${f(p.variation)} * (1.0 - 0.85 * roadPaint);
        diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.10, 1.01, 0.88), roadEdge * (1.0 - roadPaint) * (1.0 - roadWetness * 0.65));
        diffuseColor.rgb *= 1.0 - roadDose * mix(${f(p.darken)}, 0.09, roadPaint);
        ${sidewalk ? `
        // World-locked slab joints, filtered away before they alias at speed.
        vec2 slab = vRoadWorld / 1.8;
        vec2 seam = abs(fract(slab + .5) - .5);
        float px = max(.001, length(fwidth(slab)));
        float joint = 1.0 - smoothstep(.004, .009 + px, min(seam.x, seam.y));
        float tint = fract(dot(floor(slab), vec2(.417, .713))) - .5;
        diffuseColor.rgb *= 1.0 + (.105 * tint - .56 * joint) * (1.0 - smoothstep(.005, .055, px));` : ''}
        // Snow: a wind-packed layer with detail break-up; the asphalt atlas keeps faint tyre tracks
        // where the dark aggregate shows through, so the lane stays readable in snow.
        float roadSnowCover = roadSnow * (1.0 - 0.72 * roadPaint) * mix(0.72, 1.0, roadPattern.g);
        ${lanes ? 'roadSnowCover *= 1. - .61 * rubber;' : ''}
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.93, 0.95, 0.99), roadSnowCover * ${kind === 'asphalt' ? '0.88' : '0.94'});`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        ${relief ? `normal = surfaceRelief(normal, -vViewPosition, roadFineUV, roadHeight,
          ${f(relief)} * roadBaseMask * (1.0 - .80 * roadWetness) * (1.0 - .62 * roadSnowCover), 64.0);` : ''}`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, mix(${f(p.wetRough)}, 0.54, roadPaint), roadFilm);
        roughnessFactor = clamp(roughnessFactor + roadVariation * 0.04 ${relief ? '+ (aggregate.b - .5) * .38 * roadBaseMask * (1. - roadFilm) + roadGrain * roadBaseMask * mix(.16, .06, roadFilm)' : ''}, 0.12, 1.0);
        ${dirt ? 'roughnessFactor = mix(roughnessFactor, .43, mudFilm);' : ''}
        ${lanes ? 'roughnessFactor = mix(max(.25, roughnessFactor - .075 * rubber), .29, film);' : ''}
        roughnessFactor = mix(roughnessFactor, 0.92, roadSnowCover * 0.9);`)
      .replace('#include <lights_fragment_maps>', `#include <lights_fragment_maps>
        #if defined(USE_ENVMAP) && defined(RE_IndirectSpecular)
          radiance *= mix(1.0, mix(${f(p.wetEnv / p.env)}, 1.15, roadPaint), roadFilm);
          ${dirt ? 'radiance *= 1. + .75 * mudFilm;' : ''}
          ${lanes ? 'radiance *= 1. + .65 * film;' : ''}
          radiance *= 1.0 - roadSnowCover * 0.55;
        #endif`);
  };
  return material;
}
