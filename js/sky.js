import * as THREE from 'three';

// Periodic density field. Bake the octaves once; wind and lighting only change uniforms.
function cloudMap(size) {
  const data = new Uint8Array(size * size);
  const field = new Float32Array(data.length);
  let seed = 4723, weight = 1, total = 0;
  const { lerp, smoothstep } = THREE.MathUtils;
  for (let n = 8; n <= size; n *= 2) {
    const grid = new Float32Array(n * n);
    for (let i = 0; i < grid.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      grid[i] = seed / 4294967296;
    }
    for (let y = 0; y < size; y++) {
      const v = y * n / size, a = Math.floor(v) * n, b = (a + n) % grid.length;
      const fy = smoothstep(v % 1, 0, 1);
      for (let x = 0; x < size; x++) {
        const u = x * n / size, i = Math.floor(u), j = (i + 1) % n;
        const fx = smoothstep(u % 1, 0, 1);
        field[y * size + x] += weight * lerp(lerp(grid[a+i], grid[a+j], fx), lerp(grid[b+i], grid[b+j], fx), fy);
      }
    }
    total += weight;
    weight *= .63;
  }
  for (let i = 0; i < data.length; i++) data[i] = Math.round(255 * field[i] / total);
  const tex = new THREE.DataTexture(data, size, size, THREE.RedFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

export function createSky(scene, mobile) {
  const uniforms = {
    scale: { value: 1/2300 },
    density: { value: cloudMap(mobile ? 256 : 512) },
    lightDir: { value: new THREE.Vector3() },
    zenith: { value: null }, mid: { value: null }, horizon: { value: null },
    tint: { value: null }, lightColor: { value: null }, haze: { value: null },
    conditions: { value: new THREE.Vector4() }, wind: { value: 0 },
  };
  // A far-depth quad, after opaque geometry and before transparent effects. Sprite
  // geometry also skips the GTAO normal pass. No PMREM conversion of the visible sky.
  const sky = new THREE.Sprite(new THREE.ShaderMaterial({
    uniforms, depthWrite: false, defines: mobile ? { LOW_SKY: 1 } : {},
    vertexShader: `
      varying vec3 ray;
      void main() {
        vec2 clip = uv * 2.0 - 1.0;
        vec3 eye = vec3(clip.x / projectionMatrix[0][0], clip.y / projectionMatrix[1][1], -1.0);
        ray = eye * mat3(viewMatrix);
        gl_Position = vec4(clip, 1.0, 1.0);
      }`,
    fragmentShader: `
      varying vec3 ray;
      uniform sampler2D density;
      uniform vec3 lightDir, zenith, mid, horizon, tint, lightColor, haze;
      uniform vec4 conditions;
      uniform float wind, scale;
      void main() {
        vec3 d = normalize(ray);
        float h = max(0.0, d.y);
        float night = conditions.x, sun = conditions.y, cover = conditions.z;
        float angle = max(0.0, 1.0 - dot(d, lightDir));
        vec3 sky = mix(horizon, mid, smoothstep(0.0, .25, h));
        sky = mix(sky, zenith, smoothstep(.12, .65, h));
        sky += lightColor * sun * (.36 * exp(-angle * 6.0) + .7 * exp(-angle * 78.0));
        vec2 uvCloud = d.xz * .079 / (h + .115) + vec2(wind, .0) + cameraPosition.xz * scale;
        float mass = texture2D(density, uvCloud).r;
        float shade = texture2D(density, uvCloud + lightDir.xz * .012).r;
        #ifndef LOW_SKY
          mass += .21 * (texture2D(density, uvCloud * 3.67 + .31).r - .5);
        #endif
        float alpha = smoothstep(.485, .635, mass + .23 * (cover - 1.0));
        float rim = smoothstep(-.035, .11, mass - shade);
        vec3 cloud = tint * mix(vec3(.36,.44,.56), vec3(1.22,1.18,1.11), rim);
        cloud += lightColor * sun * exp(-angle * 12.0) * (.36 + rim);
        sky = mix(sky, cloud, alpha * .88 * smoothstep(.016, .16, h));
        #ifndef LOW_SKY
          // P37 天空云隙光束（仅在太阳方向小锥角内步进 5 次，共用太阳方向与云密度图）
          float sunDot = dot(d, lightDir);
          float lowSun = 1.0 - smoothstep(.15, .68, lightDir.y);
          float rayGate = sun * (1.0 - night) * smoothstep(.38, .985, sunDot)
            * smoothstep(-.015, .055, d.y) * (1.0 - smoothstep(.28, .72, h));
          if (rayGate > .002) {
            vec2 sunUV = lightDir.xz * .079 / (max(0.0, lightDir.y) + .115) + vec2(wind, .0) + cameraPosition.xz * scale;
            float trans = 0.0;
            for (int k = 1; k <= 5; k++) {
              float t = float(k) * .165;
              float sMass = texture2D(density, mix(uvCloud, sunUV, t)).r;
              float sCloud = smoothstep(.485, .635, sMass + .23 * (cover - 1.0));
              trans += (1.0 - .88 * sCloud) * (1.0 - t * .52);
            }
            trans /= 3.45;
            float fan = .32 + .68 * pow(max(0.0, sunDot), 5.5);
            sky += lightColor * rayGate * pow(trans, 1.3) * fan * (.24 + .46 * lowSun) * (1.0 - .48 * alpha);
          }
        #endif
        sky += lightColor * sun * (1.0 - .82 * alpha) *
          (5.0 - 4.0 * night) * (1.0 - smoothstep(.000032, .000082, angle));
        if (night > .01) {
          vec2 p = d.xz / (1.0 + h) * 255.0;
          vec3 q = fract(floor(p).xyx * .1031);
          q += dot(q, q.yzx + 33.33);
          float star = smoothstep(.995, 1.0, fract((q.x + q.y) * q.z));
          sky += star * night * (1.0 - alpha) * conditions.w * (1.0 - smoothstep(.0, .24, length(fract(p) - .5)));
        }
        sky = mix(haze, sky, smoothstep(-.04, .12, d.y));
        gl_FragColor = vec4(sky, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  }));
  sky.frustumCulled = false;
  sky.renderOrder = 10000;
  sky.name = 'Atmosphere';
  scene.add(sky);
  const update = (p, direction, night, dt) => {
    uniforms.lightDir.value.copy(direction);
    uniforms.zenith.value = p.zenith;
    uniforms.mid.value = p.mid;
    uniforms.horizon.value = p.horizon;
    uniforms.haze.value = p.fogColor;
    uniforms.tint.value = p.cloudTint;
    uniforms.lightColor.value = p.sunColor;
    uniforms.conditions.value.set(night, p.sunSprite, p.cloudMul, 1 - .95 * p.wet);
    uniforms.wind.value += dt * .0023;
  };
  update.field = uniforms;
  return update;
}
