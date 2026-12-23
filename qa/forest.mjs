import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { visualSession } from './visual-session.mjs';

await visualSession('p46',async ({page,layout,outDir,issues}) => {
  const mobile = layout === 'mobile';
  await page.evaluate(mobile => {
    adaptiveQuality.setEnabled(false);
    game.update = () => 0;
    const grass = scene.getObjectByName('forest-edge-grass');
    const sprays = scene.getObjectByName('forest-pine-sprays');
    if (!!grass === mobile || !!sprays === mobile) throw Error('wrong device profile');
    const gl = renderer.getContext(), pixel = new Uint8Array(4);
    window.runForest = (route,high,detail) => {
      const seen = new Set();
      if (adaptiveQuality.manualHigh !== high) document.getElementById('btn-quality').click();
      if (adaptiveQuality.highEffects() !== high) throw Error('profile switch');
      const {curve} = game.world[route], center = route === 'mountainRoad' ? .55 : .41;
      const calls = [], times = [], counts = [], images = {};
      const draw = d => {
        const t = center+d/curve.getLength(), p = curve.getPointAt(t), dir = curve.getTangentAt(t);
        game.player.reset(p,Math.atan2(dir.x,dir.z));
        camera.position.copy(p).addScaledVector(dir,-6); camera.position.y += 2.6;
        camera.lookAt(p.clone().addScaledVector(dir,10));
        renderer.info.autoReset = false; renderer.info.reset();
        const start = performance.now();
        composer.render(1/60);
        gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
        return performance.now()-start;
      };
      for (let i=0;i<9;i++) scenery.update(.05,detail);
      if (grass && (grass.visible !== detail || sprays.visible !== detail)) throw Error('layer switch');
      for (let i=0;i<3;i++) draw(-40);
      for (let i=0;i<=40;i++) {
        const d = 40-4*Math.abs(20-i);
        scenery.update(1/60,detail);
        times.push(draw(d)); calls.push(renderer.info.render.calls);
        if (i===10) images.center = renderer.domElement.toDataURL().split(',')[1];
        if (!grass || !detail) continue;
        if (!grass.count || !sprays.count) throw Error(`missing vegetation ${route} ${d}`);
        const roots = new Set();
        for (let j=0;j<grass.count;j++) {
          const a = grass.instanceMatrix.array, x = a[j*16+12], z = a[j*16+14], id = `${x}/${z}`;
          roots.add(id);
          if (seen.has(id)) continue;
          seen.add(id);
          for (let k=0;k<16;k++) {
            const angle = k*Math.PI/8;
            if (game.world.onAnyRoad({x:x+.54*Math.cos(angle),z:z+.54*Math.sin(angle)})) throw Error('road intrusion');
          }
        }
        if (i<=20) counts.push(roots);
        else {
          const before = counts[40-i];
          if (before.size !== roots.size || [...roots].some(key=>!before.has(key))) throw Error('unstable tiles');
        }
      }
      const percentile = (a,q)=>a.sort((x,y)=>x-y)[Math.floor(q*a.length)];
      return {images,calls:percentile(calls,.5),median:percentile(times,.5),p95:percentile(times,.95),checked:seen.size};
    };
  },mobile);
  for (const route of ['mountainRoad','westLake']) for (const profile of (mobile ? ['low','high'] : ['low','highBase','high'])) {
    const {images,...stats} = await page.evaluate((r,p)=>window.runForest(r,p!=='low',p==='high'),route,profile);
    const name = `${layout}-${route}-${profile}`;
    console.log(name,stats);
    await writeFile(`${outDir}/${name}.png`,Buffer.from(images.center,'base64'));
  }
  assert.deepEqual(issues,[]);
});
