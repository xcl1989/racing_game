import { silentArgs, silencePage } from './silent.mjs';
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import puppeteer from 'puppeteer-core';
const root = new URL('..', import.meta.url).pathname, threeDir = process.env.THREE_DIR && resolve(process.env.THREE_DIR);
const chrome = process.env.CHROME_BIN ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };
const server = createServer((req, res) => {
  const file = new URL(req.url, 'http://localhost').pathname.slice(1) || 'index.html';
  if (file === 'favicon.ico') { res.writeHead(204).end(); return; }
  if (!/^(?:index\.html$|(?:js|css|models|fonts|vendor)\/[\w./-]+$)/.test(file) || file.split('/').includes('..')) { res.writeHead(404).end(); return; }
  let targetPath = join(root, file);
  if (threeDir && file.startsWith('vendor/three/')) {
    const p = resolve(threeDir, file.slice('vendor/three/'.length));
    if (!p.startsWith(threeDir + sep)) { res.writeHead(404).end(); return; }
    targetPath = p;
  }
  const stream = createReadStream(targetPath);
  stream.once('open', () => { res.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream' }); stream.pipe(res); });
  stream.once('error', () => { if (!res.headersSent) res.writeHead(404).end(); else res.destroy(); });
  res.on('close', () => stream.destroy());
});
await new Promise((d) => server.listen(0, '127.0.0.1', d));
const browser = await puppeteer.launch({ executablePath: chrome, args: [...silentArgs, '--enable-unsafe-swiftshader'] });
const target = `http://127.0.0.1:${server.address().port}/`;
const page = await browser.newPage();
await silencePage(page);
await page.setViewport({ width: 1280, height: 720 });
const errors = [];
await page.setRequestInterception(true);
page.on('request', (req) => {
  const url = req.url();
  if (/^https?:\/\//.test(url) && !url.startsWith(target)) { errors.push(`external request: ${url}`); return req.abort(); }
  return req.continue();
});
page.on('pageerror', e => errors.push(e.message));
page.on('console', m => { if (m.type() === 'error' || /GL_INVALID|Planar preview unavailable/.test(m.text())) errors.push(m.text()); });
page.on('response', r => { if (r.status() >= 400) errors.push(r.url()); });
page.on('requestfailed', r => errors.push(r.url()));
try {
  await page.goto(`http://127.0.0.1:${server.address().port}/?planar=1`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.game && document.querySelector('#menu').style.display === 'flex', { timeout: 90000 });
  await page.evaluate(() => { game.startMode('free'); });
  await page.keyboard.down('ArrowUp');
  await page.waitForFunction(() => Math.abs(game.player.speed) > .1, { timeout: 30000 });
  await page.keyboard.up('ArrowUp');
  await page.waitForFunction(() => scene.children.some(o => o.material?.customProgramCacheKey?.().endsWith(':planar')));
  console.log(await page.evaluate(() => {
    adaptiveQuality.setEnabled(false);
    game.togglePause();
    if (game.state !== 'paused') throw Error('pause');
    game.togglePause();
    if (game.state !== 'running') throw Error('resume');
    weather.setLighting('night'); weather.force('rain');
    for (let i = 0; i < 950 && (weather.night < 1 || weather.wet < .999); i++) weather.update(1/30, camera.position);
    if (weather.night < .99 || weather.wet < .99) throw Error('night rain');
    const lake = scene.children.find(o => o.material?.userData.wu?.uShoreR.value > 100 && o.material.userData.wu.uShoreMode.value === 0);
    const r = lake.material.userData.wu.uShoreR.value;
    const render = renderer.render.bind(renderer);
    let passes = 0, mirrorY;
    renderer.render = (s,c) => {
      if (s === scene && c !== camera && c.isPerspectiveCamera) { passes++; mirrorY = (c.position.y + camera.position.y)/2; }
      return render(s,c);
    };
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(Error('reflection frames timed out')), 30000);
      const samples = [75,66,60,54,45,54,60,66,75,75,75], expected = [1,.5,0,.5,1,.5,0,.5,1,0,1];
      let i = 0;
      game.update = () => 0;
      function move() {
        const {x,z} = lake.position;
        game.player.reset({x: x + r + samples[i], y: 0, z}, -Math.PI/2);
        passes = 0;
      }
      const update = weather.update.bind(weather);
      weather.update = (...args) => {
        move();
        camera.position.set(lake.position.x + r + samples[i], 5, lake.position.z);
        camera.lookAt(lake.position);
        update(...args);
      };
      const original = composer.render.bind(composer);
      composer.render = (...args) => {
        original(...args);
        const d = Math.hypot(camera.position.x-lake.position.x,camera.position.z-lake.position.z)-r;
        const u = renderer.properties.get(lake.material).uniforms;
        if (!u?.mirrorGain) return reject(Error('lake shader unavailable'));
        const road = scene.children.find(o => o.material?.userData.roadSurface === 'asphalt' && renderer.properties.get(o.material).uniforms?.mirrorGain);
        if (!road) return reject(Error('road shader unavailable'));
        const asphalt = renderer.properties.get(road.material).uniforms.mirrorGain.value;
        if (Math.min(asphalt,u.mirrorGain.value) !== 0 || (d < 60 ? asphalt : u.mirrorGain.value) !== 0)
          return reject(Error('wrong receiver'));
        const gain = Math.max(asphalt,u.mirrorGain.value);
        if (Math.abs(d-samples[i]) > .01 || Math.abs(gain-expected[i]) > .01 || passes !== Number(expected[i]>0) ||
            (passes && Math.abs(mirrorY - (d < 60 ? lake.position.y : .04)) > .001))
          return reject(Error(JSON.stringify({i,d,gain,passes,mirrorY})));
        // A light projected by the mirror must line up with its virtual image
        // in the main camera (the reflected camera reverses horizontal parity).
        if (passes) {
          const light = camera.position.clone();
          light.x -= 18; light.y = 1; light.z += 2;
          const projected = light.clone().applyMatrix4(u.mirrorVP.value);
          light.y = 2 * mirrorY - light.y;
          light.project(camera);
          if (Math.hypot(projected.x + light.x, projected.y - light.y) > .0001)
            return reject(Error('mirror projection drift'));
        }
        if (i === 8) {
          adaptiveQuality.setEnabled(true);
          for (let n=0;n<130;n++) adaptiveQuality.recordFrame(40,true);
          if (adaptiveQuality.level !== 1) return reject(Error('first downgrade'));
        } else if (i === 9) {
          for (let n=0;n<750;n++) adaptiveQuality.recordFrame(16,true);
          if (adaptiveQuality.level !== 0) return reject(Error('recovery'));
        }
        if (++i === samples.length) { clearTimeout(timeout); weather.update = update; renderer.render = render; composer.render = original; resolve('night rain: 9 frames + downgrade/recovery OK'); }

      };
    });
  }));
  if (errors.length) throw Error(errors.join('\n'));
} finally { await browser.close(); server.close(); }
