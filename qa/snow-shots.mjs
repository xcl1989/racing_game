// qa/snow-shots.mjs — Backlog §5: same camera, sunny vs snow, city + highway, day and night. Visual QA only.
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import puppeteer from 'puppeteer-core';
const root = new URL('..', import.meta.url).pathname, threeDir = process.env.THREE_DIR && resolve(process.env.THREE_DIR);
const chrome = process.env.CHROME_BIN ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.woff2': 'font/woff2' };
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
await mkdir('shots/p18-snow', { recursive: true });
await new Promise((d) => server.listen(0, '127.0.0.1', d));
const target = `http://127.0.0.1:${server.address().port}/`;
const browser = await puppeteer.launch({ executablePath: chrome, args: ['--enable-unsafe-swiftshader'] });
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 720 });
const issues = [];
page.on('pageerror', (e) => issues.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error' && m.text().includes('THREE')) issues.push(m.text()); });
await page.setRequestInterception(true);
page.on('request', (req) => {
  const url = req.url();
  if (/^https?:\/\//.test(url) && !url.startsWith(target)) { issues.push(`external request: ${url}`); return req.abort(); }
  return req.continue();
});
await page.goto(target, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.game && document.querySelector('#menu').style.display === 'flex', { timeout: 60000 });
await page.waitForFunction(() => Object.values(window.carDebug.templates).filter(Boolean).length === 11, { timeout: 60000 });
const spots = { city: { route: null, x: 1050, z: 310, yaw: 0 }, highway: { route: 'highway', t: 0.30 } };
for (const [name, spot] of Object.entries(spots)) {
  for (const mode of ['day', 'night']) {
    for (const kind of ['sunny', 'snow']) {
      await page.evaluate(async ({ spot, mode, kind }) => {
        const g = window.game;
        g.update = () => 0; // freeze game logic; keep the render loop for weather/lighting sync
        g.startMode('free'); g.state = 'running';
        if (spot.route) {
          const R = g.world[spot.route], pt = R.curve.getPointAt(spot.t), tan = R.curve.getTangentAt(spot.t);
          spot = { x: pt.x, z: pt.z, yaw: Math.atan2(tan.x, tan.z) };
        }
        g.player.reset({ x: spot.x, y: g.heightAt(spot), z: spot.z }, spot.yaw);
        g.player.group.visible = true;
        window.weather.setLighting(mode);
        // Pin once; the natural rotation (>= 80 s) cannot fire before the ~37 s crossfade + accumulation.
        if (window.weather.type !== kind || window.weather.snow > 0) window.weather.force(kind);
        const V = g.player.pos.constructor;
        window.__freezeCam = () => {
          const t = new V(Math.sin(spot.yaw), 0, Math.cos(spot.yaw)), s = new V(t.z, 0, -t.x);
          window.camera.position.copy(g.player.pos).addScaledVector(t, -11).addScaledVector(s, 4).add(new V(0, 3.6, 0));
          window.camera.lookAt(g.player.pos.clone().addScaledVector(t, 14).add(new V(0, 1, 0)));
        };
        if (!window.__camHooked) {
          window.__camHooked = true;
          window.composer.render = ((orig) => function (...a) { window.__freezeCam(); return orig.apply(this, a); })(window.composer.render.bind(window.composer));
        }
        const nightTarget = mode === 'day' ? 0 : 0.995;
        for (let i = 0; i < 3600 && (Math.abs(window.weather.night - nightTarget) > 0.01 || window.weather.type !== kind || (kind === 'snow' && window.weather.snow < 0.99) || (kind === 'sunny' && window.weather.snow > 0)); i++) {
          window.weather.update(1 / 30, window.camera.position);
          window.nightDriving.sync();
          g.player.wet = window.weather.wet; g.player.snow = window.weather.snow;
          const roads = await import('./js/roads.js');
          roads.setRoadWet(window.weather.wet); roads.setRoadSnow(window.weather.snow);
        }
        for (let i = 0; i < 90; i++) { window.weather.update(1 / 30, window.camera.position); window.nightDriving.sync(); window.renderer.toneMappingExposure = window.weather.exposure; }
      }, { spot, mode, kind });
      const probe = await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r({
        mode: window.weather.mode, night: +window.weather.night.toFixed(2), type: window.weather.type, snow: +window.weather.snow.toFixed(2), wet: +window.weather.wet.toFixed(2),
        particles: window.snowSystem.points.visible, fogFar: +window.game.track.gatesGroup.parent.fog.far.toFixed(0),
        calls: window.renderer.info.render.calls })))));
      await page.screenshot({ path: `shots/p18-snow/${name}-${mode}-${kind}.png` });
      console.log(`shots/p18-snow/${name}-${mode}-${kind}.png`, JSON.stringify(probe));
    }
  }
}
if (issues.length) { console.error(issues.join('\n')); process.exitCode = 1; }
await browser.close(); server.close();
