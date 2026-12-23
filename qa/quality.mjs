// node qa/quality.mjs desktop|mobile — P40 fixed views, independent of the driving camera.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { visualSession } from './visual-session.mjs';

const spots = [
  ['city', null, 0], ['highway', 'highway', .30], ['mountain', 'mountainRoad', .55],
  ['lake', 'westLake', .45], ['valley', 'country', .62], ['trail', 'trail', .42],
  ['city-night', null, 0, 'night'], ['lake-rain', 'westLake', .45, 'day', 'rain'],
];
await visualSession('p40-quality', async ({ page, layout, issues, outDir }) => {
  await page.setViewport({ ...page.viewport(), width: 896, height: 448 });
  await page.addStyleTag({ content: 'body > div { display:none !important }' });
  const stats = await page.evaluate(() => {
    game.update = () => 0;
    const water = [];
    let ground;
    scene.traverse(o => {
      if (o.material?.customProgramCacheKey?.().startsWith('water-v3:')) water.push(o.material.normalMap);
      if (o.geometry?.parameters?.width === 5200 && o.geometry.type === 'PlaneGeometry') ground = o.material;
    });
    const mountain = scene.getObjectByName('drivable-mountain').material;
    if (!ground?.map || mountain.map !== ground.map || !ground.normalMap || mountain.normalMap !== ground.normalMap) throw Error('Terrain texture mismatch');
    return { water: water.length, sources: new Set(water.map(t => t.source)).size,
      transforms: new Set(water.map(t => t.offset)).size, dpr: renderer.getPixelRatio() };
  });
  console.log(layout, stats);
  assert(stats.water >= 3 && stats.sources === 1 && stats.transforms === stats.water);
  const views = [];
  for (const [name, route, t, phase = 'day', kind = 'sunny'] of spots) {
    const view = await page.evaluate(async ({ name, route, t, phase, kind }) => {
      const curve = route && game.world[route].curve;
      const V = game.player.pos.constructor;
      const p = curve ? curve.getPointAt(t) : new V(1050, 0, 310);
      p.y = game.heightAt(p);
      const dir = curve ? curve.getTangentAt(t) : new V(0, 0, 1);
      if (name.startsWith('lake')) dir.set(660 - p.x, 0, -560 - p.z).normalize();
      game.player.reset(p, Math.atan2(dir.x, dir.z));
      game.player.group.visible = true;
      const eye = p.clone().addScaledVector(dir, -8);
      eye.y += name.startsWith('lake') ? 6 : 3.3;
      const aim = p.clone().addScaledVector(dir, 13);
      aim.y += 1;
      weather.setLighting(phase);
      for (let i = 0; i < 960; i++) {
        const w = weather.debug();
        if (w.mix === 1 && w.cur === kind && w.phase === (phase === 'night' ? 2 : 0)) break;
        if (w.mix === 1 ? w.cur !== kind : w.next !== kind) weather.force(kind);
        weather.update(1 / 30, eye);
      }
      if (weather.debug().cur !== kind || weather.debug().phase !== (phase === 'night' ? 2 : 0)) throw Error('Unsettled ' + name);
      const original = composer.render;
      composer.render = function (...args) {
        camera.position.copy(eye);
        camera.lookAt(aim);
        camera.fov = 58;
        camera.updateProjectionMatrix();
        original.apply(this, args);
      };
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      composer.render = original;
      composer.render();
      return { name, eye: eye.toArray(), aim: aim.toArray(), fog: [scene.fog.near, scene.fog.far],
        far: camera.far, png: renderer.domElement.toDataURL().split(',')[1] };
    }, { name, route, t, phase, kind });
    const { png, ...record } = view;
    assert(record.fog[1] < record.far && png.length > 10000, name);
    views.push(record);
    await writeFile(join(outDir, `${layout}-${name}.png`), Buffer.from(png, 'base64'));
  }
  assert.deepEqual(issues, []);
  await writeFile(join(outDir, `${layout}.json`), JSON.stringify({ stats, views }, null, 2));
  console.log(layout, views.length, 'views passed');
});
