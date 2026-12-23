import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { visualSession } from './visual-session.mjs';

await visualSession('p39-photo', async ({ page, layout, issues, outDir }) => {
  const click = id => page.evaluate(id => document.getElementById(id).click(), id);
  const state = () => page.evaluate(() => [game.state, game.elapsed, JSON.stringify(localStorage), composer.passes.length]);
  await click('pause-photo');
  assert.equal(await page.$('dialog[open]'), null);
  await page.keyboard.press('Escape');
  await page.waitForSelector('#pauseMenu', { visible: true });
  const before = await state();
  await page.waitForFunction(() => { const b = document.querySelector("#pause-photo"), r = b.getBoundingClientRect(); return document.elementFromPoint(r.x + r.width/2,r.y + r.height/2) === b; });
  if (layout === 'mobile') await page.tap('#pause-photo');
  else await page.click('#pause-photo');
  await page.waitForSelector("#photo[open]",{timeout:2000});
  await click('photo-add');
  const x = await page.evaluate(() => camera.position.toArray().join());
  await page.keyboard.down('d');
  await page.waitForFunction(x => camera.position.toArray().join() !== x, {}, x);
  await page.keyboard.up('d');
  await click('photo-add');
  await click('photo-play');
  await page.waitForFunction(() => document.querySelector('#photo-play').textContent === '播放', { timeout: 60000 });
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  await page.waitForSelector('#photo-play:disabled');
  await page.evaluate(() => {
    for (const [id, value] of [['lens-mm', 30], ['lens-f', 40], ['lens-m', 8]]) {
      const input = document.getElementById(id);
      input.value = value;
      input.dispatchEvent(new Event('input'));
    }
  });
  assert(Math.abs(await page.evaluate(() => camera.getFocalLength()) - 30) < .01);
  await click('photo-dof');
  await page.waitForSelector('#photo-dof[aria-pressed=true]');
  await page.waitForFunction(() => composer.passes.at(-2).uniforms.focus?.value === 8);
  await page.screenshot({ path: join(outDir, layout + '.png') });
  const cdp = await page.createCDPSession();
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: outDir, eventsEnabled: true });
  const download = new Promise(resolve => cdp.once('Browser.downloadWillBegin', e => resolve(e.suggestedFilename)));
  await click('photo-save');
  const file = await Promise.race([download, new Promise((_, reject) => setTimeout(() => reject(Error('PNG timeout')), 10000).unref())]);
  for (let i = 0; i < 100 && !existsSync(join(outDir, file)); i++) await new Promise(r => setTimeout(r, 100));
  const png = await readFile(join(outDir, file));
  assert.equal(png.toString('ascii', 1, 4), 'PNG');
  assert(png.length > 10000);
  await page.keyboard.press('Escape');
  assert.deepEqual(await state(), before);
  await click('btn-resume');
  assert.equal((await state())[0], 'running');
  // Free roam cannot settle a race. Enter the results screen through a real finish.
  const finished = await page.evaluate(() => {
    game.startMode('drag');
    const drive = { throttle: 1, steer: 0, brake: 0 };
    for (let i = 0; i < 2400 && game.state !== 'finished'; i++) game.update(1 / 30, drive);
    return game.state;
  });
  assert.equal(finished, 'finished');
  await click('result-photo');
  await page.waitForSelector('#photo[open]');
  await click('photo-exit');
  assert.equal((await state())[0], 'finished');
  assert.deepEqual(issues, []);
  console.log(layout, 'photo passed', png.length);
});
