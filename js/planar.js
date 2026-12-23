// P35 desktop experiment: one obliquely clipped mirror per frame, not per mesh.
import * as THREE from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';

export function createPlanar(scene, renderer, camera) {
  const mirror = new Reflector(new THREE.PlaneGeometry(), { textureWidth: 480, textureHeight: 270, multisample: 0 });
  mirror.rotation.x = -Math.PI / 2;
  const vp = new THREE.Matrix4();
  const uniforms = { mirrorVP: { value: vp }, mirrorMap: { value: null }, mirrorY: { value: 0 }, mirrorGain: { value: 0 } };
  const lakeGain = { value: 0 };
  const lakes = [], receivers = new Set();
  scene.traverse(obj => {
    const m = obj.material;
    const water = m?.userData?.wu;
    const lake = water && water.uShoreMode.value === 0 && water.uShoreR.value > 100;
    if (!lake && m?.userData?.roadSurface !== 'asphalt') return;
    if (lake) lakes.push(obj);
    if (receivers.has(m)) return;
    receivers.add(m);
    const prior = m.onBeforeCompile, key = m.customProgramCacheKey();
    m.customProgramCacheKey = () => key + ':planar';
    m.onBeforeCompile = function(shader, r) {
      prior.call(this, shader, r);
      Object.assign(shader.uniforms, uniforms);
      if (lake) shader.uniforms.mirrorGain = lakeGain;
      shader.fragmentShader = `uniform mat4 mirrorVP; uniform sampler2D mirrorMap;
        uniform float mirrorY, mirrorGain;\n` + shader.fragmentShader.replace('#include <opaque_fragment>', `
        vec3 surfacePoint = cameraPosition - vViewPosition * mat3(viewMatrix);
        float flatMask = 1. - smoothstep(.06,.22,abs(surfacePoint.y - mirrorY));
        if (mirrorGain * flatMask > .001) {
          vec4 proj = mirrorVP * vec4(surfacePoint.x,mirrorY,surfacePoint.z,1.);
          vec2 uv = proj.xy / max(.001,proj.w) * .5 + .5;
          float edgeFade = 1. - smoothstep(.45,.50,max(abs(uv.x-.5),abs(uv.y-.5)));
          ${lake ? 'uv += (normal.xy - (viewMatrix * vec4(0.,1.,0.,0.)).xy) * .006;' : 'uv.y += roadVariation * .004;'}
          vec3 sampleColor = texture2D(mirrorMap,uv).rgb;
          float strength = ${lake ? '.39' : '.31 * roadFilm * (1.-roadPaint) * (1.-roadSnow)'};
          outgoingLight = mix(outgoingLight,sampleColor,strength*mirrorGain*edgeFade*flatMask);
        }
        #include <opaque_fragment>`);
    };
    m.needsUpdate = true;
  });
  return function reflect(wet, enabled) {
    lakeGain.value = uniforms.mirrorGain.value = 0;
    if (!enabled) return;
    const p = camera.position;
    // Fade through the existing water film at the handoff, never blend two
    // incompatible projections or pay for a second pass. Use horizontal metres.
    let shore = Infinity, y = .04;
    for (const lake of lakes) {
      const dx = p.x - lake.position.x, dz = p.z - lake.position.z;
      const distance = Math.sqrt(dx*dx + dz*dz) - lake.material.userData.wu.uShoreR.value;
      if (distance < shore) {
        shore = distance;
        if (shore < 60) y = lake.position.y;
      }
    }
    const gain = shore < 60
      ? 1 - THREE.MathUtils.smoothstep(shore, 48, 60)
      : THREE.MathUtils.smoothstep(shore, 60, 72) * THREE.MathUtils.smoothstep(wet, .65, 1);
    if (gain <= .001 || p.y < y + .2) return;
    mirror.position.y = y;
    mirror.updateMatrixWorld(); camera.updateMatrixWorld();
    // Receivers are part of this scene. Unbind the target during its own pass.
    uniforms.mirrorMap.value = null;
    mirror.onBeforeRender(renderer, scene, camera);
    vp.multiplyMatrices(mirror.camera.projectionMatrix,mirror.camera.matrixWorldInverse);
    uniforms.mirrorMap.value = mirror.getRenderTarget().texture;
    uniforms.mirrorY.value = y;
    // A road and a lake may share nearly the same elevation, but not a projection.
    if (shore < 60) lakeGain.value = gain;
    else uniforms.mirrorGain.value = gain;
  };
}
