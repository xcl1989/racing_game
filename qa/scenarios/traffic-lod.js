// Render the center crop at driving-camera pixel density, with no road behind
// the car. Alpha readback distinguishes a submitted draw from a visible car.
async () => {
  const THREE = await import('three');
  const { installVisibility } = await import('/js/visibility.js');
  const mobile = /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent);
  const limit = mobile ? 135 : 185;
  const stage = new THREE.Scene();
  stage.fog = new THREE.Fog(0xdddddd, 300, 600);
  stage.add(new THREE.HemisphereLight(0xffffff, 0x888888, 2));
  const cam = new THREE.PerspectiveCamera(65, 16/9, .5, 800);
  // Clip via viewport, not view offset: the projection controls LOD distance.
  cam.position.y = .7;
  const target = new THREE.WebGLRenderTarget(32, 32);
  target.viewport.set(-624, -344, 1280, 720);
  const pixels = new Uint8Array(32 * 32 * 4);
  const oldTarget = renderer.getRenderTarget(), clear = renderer.getClearColor(new THREE.Color());
  const alpha = renderer.getClearAlpha(), auto = renderer.autoClear;
  const car = {};
  installVisibility(stage, [car], mobile);
  const proxy = stage.getObjectByName('distant-traffic');
  const sequence = [[.89,0],[.99,0],[1.001,1],[.999,1],[.901,1],[.899,0],[.901,0]];
  let frames = 0, minPixels = Infinity, maxShift = 0;
  try {
    renderer.autoClear = true;
    renderer.setClearColor(0, 0);
    renderer.setRenderTarget(target);
    for (const source of game.traffic) {
      car.group = source.group.clone();
      car.color = source.color;
      car.group.visible = true;
      stage.add(car.group);
      for (const yaw of [0, Math.PI, Math.PI / 2]) {
        car.group.rotation.set(0, yaw, 0);
        let prev;
        for (const [scale, expected] of sequence) {
          car.group.position.set(0, 0, -limit * scale);
          renderer.render(stage, cam);
          if (!car.group.visible || proxy.count !== expected) throw Error(`LOD state at ${scale}: ${proxy.count}`);
          renderer.readRenderTargetPixels(target, 0, 0, 32, 32, pixels);
          let n = 0, x = 0, y = 0;
          for (let i=0; i<1024; i++) if (pixels[i*4+3] > 64) {
            n++; x += i % 32; y += i >> 5;
          }
          if (!n) throw Error(`Invisible traffic at ${scale}, yaw ${yaw}, frame ${frames}`);
          x /= n; y /= n;
          if (prev && prev.expected !== expected) maxShift = Math.max(maxShift, Math.hypot(x-prev.x, y-prev.y));
          prev = { x, y, expected };
          minPixels = Math.min(minPixels, n);
          frames++;
        }
      }
      stage.remove(car.group);
    }
    if (!frames || maxShift > 2) throw Error(`Traffic silhouette shift ${maxShift}px in ${frames} frames`);
    return { frames, minPixels, maxShift: +maxShift.toFixed(2) };
  } finally {
    renderer.setRenderTarget(oldTarget);
    renderer.setClearColor(clear, alpha);
    renderer.autoClear = auto;
    proxy.dispose(); proxy.geometry.dispose(); proxy.material.dispose(); target.dispose();
  }
}
