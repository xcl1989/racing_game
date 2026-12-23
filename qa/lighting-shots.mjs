import { silentArgs, silencePage } from './silent.mjs';
// qa/lighting-shots.mjs — P17 §4.2: same camera, day / dusk / night, city + highway. Visual QA only.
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
const target = `http://127.0.0.1:${server.address().port}/`;
const browser = await puppeteer.launch({ executablePath: chrome, args: [...silentArgs, '--enable-unsafe-swiftshader'] });
const page = await browser.newPage();
await silencePage(page);
await page.setViewport({ width: 1280, height: 720 });
await page.setRequestInterception(true);
page.on('request', (req) => {
  const url = req.url();
  if (/^https?:\/\//.test(url) && !url.startsWith(target)) return req.abort();
  return req.continue();
});
await page.goto(target, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.game && document.querySelector('#menu').style.display === 'flex', { timeout: 60000 });
await page.waitForFunction(() => Object.values(window.carDebug.templates).filter(Boolean).length === 11, { timeout: 60000 });
// Spots are resolved from real route samples in-page (no guessed coordinates).
const spots = { city: { route: null, x: 1050, z: 310, yaw: 0 }, highway: { route: 'highway', t: 0.30 } };
for (const [name, spot] of Object.entries(spots)) {
  for (const mode of ['day', 'dusk', 'night']) {
    await page.evaluate(async ({ spot, mode }) => {
      const g = window.game;
      g.update = () => 0; // freeze game logic; keep the render loop for lighting sync
      g.startMode('free'); g.state = 'running';
      if (spot.route) {
        const R = g.world[spot.route], pt = R.curve.getPointAt(spot.t), tan = R.curve.getTangentAt(spot.t);
        spot = { x: pt.x, z: pt.z, yaw: Math.atan2(tan.x, tan.z) };
      }
      g.player.reset({ x: spot.x, y: g.heightAt(spot), z: spot.z }, spot.yaw);
      g.player.group.visible = true;
      window.weather.setLighting(mode);
      const V = g.player.pos.constructor;
      window.__freezeCam = () => {
        const t = new V(Math.sin(spot.yaw), 0, Math.cos(spot.yaw)), s = new V(t.z, 0, -t.x);
        window.camera.position.copy(g.player.pos).addScaledVector(t, -11).addScaledVector(s, 4).add(new V(0, 3.6, 0));
        window.camera.lookAt(g.player.pos.clone().addScaledVector(t, 14).add(new V(0, 1, 0)));
        window.renderer.info.autoReset = false; window.renderer.info.reset();
      };
      if (!window.__camHooked) {
        window.__camHooked = true;
        window.composer.render = ((orig) => function (...a) { window.__freezeCam(); return orig.apply(this, a); })(window.composer.render.bind(window.composer));
      }
      // Day and dusk both have zero night weight. Wait for the actual solar phase.
      const target = ['day', 'dusk', 'night'].indexOf(mode);
      for (let i = 0; i < 950 && window.weather.debug().phase !== target; i++) {
        window.weather.update(1 / 30, window.camera.position);
        window.nightDriving.sync();
      }
      if (window.weather.debug().phase !== target) throw Error(`Lighting did not settle: ${mode}`);
      for (let i = 0; i < 90; i++) { window.weather.update(1 / 30, window.camera.position); window.nightDriving.sync(); window.renderer.toneMappingExposure = window.weather.exposure; }
    }, { spot, mode });
    const probe = await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r({
      mode: window.weather.mode, night: +window.weather.night.toFixed(2), type: window.weather.type,
      rendererExp: +window.renderer.toneMappingExposure.toFixed(2), state: window.game.state,
      beam: window.nightDriving.debug(), toast: document.getElementById('toast')?.textContent })))));
    await page.screenshot({ path: `shots/p17-lighting/${name}-${mode}.png` });
    console.log(`shots/p17-lighting/${name}-${mode}.png`, JSON.stringify(probe));
  }
}
await browser.close(); server.close();
