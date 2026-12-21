import { Vector4 } from 'three';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

// Fold into r160's HDR output, before tone mapping. No extra render target.
const finish = `
  if (raceLens.x >= 0.0) {
    vec3 c = gl_FragColor.rgb;
    float night = raceLens.y;
    float wet = raceLens.z;
    float edge = smoothstep(0.19, 0.50, abs(vUv.x - 0.5));
    float shutter = edge * raceLens.x;
    if (shutter > 0.002) {
      vec2 stepUV = (vec2(0.5, 0.59) - vUv) * shutter * 0.009;
      vec3 trail = texture2D(tDiffuse, vUv + stepUV).rgb
                 + texture2D(tDiffuse, vUv + stepUV * 2.0).rgb;
      if (raceLens.w > 0.5) {
        trail += texture2D(tDiffuse, vUv + stepUV * 3.0).rgb
               + texture2D(tDiffuse, vUv + stepUV * 4.0).rgb;
        trail *= 0.5;
      }
      c = mix(c, trail * 0.5, 0.72);
    }
    // Keep blacks neutral and let warm headlights separate from cool asphalt.
    float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
    float lights = smoothstep(0.22, 1.25, luma);
    vec3 shadows = vec3(-0.046, 0.008, 0.065) * (0.6 + night + wet * 0.5);
    vec3 sun = vec3(0.045, 0.012, -0.035) * (1.0 - night) * (1.0 - wet);
    c *= 1.0 + mix(shadows, sun, lights);
    c += (c - vec3(luma)) * (0.065 + 0.045 * night);
    // Gentle toe lift for shaded streets, retaining true black and bright lamps.
    float lift = (1. - smoothstep(.03, .42, luma)) * (.085 + .07 * night);
    vec2 radius = (vUv - vec2(.5,.54)) * vec2(1.,.82);
    float rolloff = smoothstep(.09,.41,dot(radius,radius));
    c *= (1. + lift) * (1. - rolloff * (.095 + .07 * raceLens.x));
    gl_FragColor.rgb = max(c, vec3(0.0));
  }
`;

export function createRaceOutput() {
  const pass = new OutputPass();
  const lens = new Vector4(-1, 0, 0, 0);
  pass.uniforms.raceLens = { value: lens };
  const sample = 'gl_FragColor = texture2D( tDiffuse, vUv );';
  pass.material.fragmentShader = pass.material.fragmentShader
    .replace('varying vec2 vUv;', 'varying vec2 vUv;\nuniform vec4 raceLens;')
    .replace(sample, sample + finish);
  return pass;
}
