// Compare the pre-upgrade shaders with current shaders at fixed cameras.
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import puppeteer, { KnownDevices } from 'puppeteer-core';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
const root = new URL('..', import.meta.url).pathname, cdn = 'https://cdn.jsdelivr.net/npm/three@0.160.0/', threeDir = process.env.THREE_DIR && resolve(process.env.THREE_DIR);
const chrome = process.env.CHROME_BIN ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.woff2': 'font/woff2' };
const server = createServer((req, res) => {
  const file = new URL(req.url, 'http://localhost').pathname.slice(1) || 'index.html';
  if (!/^(?:index\.html$|(?:js|css|models|fonts)\/[\w./-]+$)/.test(file) || file.split('/').includes('..')) { res.writeHead(404).end(); return; }
  const stream = createReadStream(join(root, file));
  stream.once('open', () => { res.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream' }); stream.pipe(res); });
  stream.once('error', () => { if (!res.headersSent) res.writeHead(404).end(); else res.destroy(); });
  res.on('close', () => stream.destroy());
});
const nature = process.env.NATURE_SHOTS === '1';
const baseRef = process.env.MATERIAL_BASE_REF ?? (nature ? '57431fd' : 'eccd7ac');
const out = nature ? 'shots/p23' : 'shots/p20-materials';
const modules = nature ? ['roads.js', 'lake-detail.js', 'water.js', 'scenery.js'] : ['roads.js', 'world-surface-finish.js'];
const oldSources = new Map();
for (const name of modules) {
  const source = nature && process.env.NATURE_BASE_DIR ? await readFile(resolve(process.env.NATURE_BASE_DIR, name)) :
    execFileSync('git', ['show', `${baseRef}:js/${name}`], { cwd: root });
  oldSources.set(`/js/${name}`, source);
}
await mkdir(out, { recursive: true });
await new Promise((d) => server.listen(0, '127.0.0.1', d));
const browser = await puppeteer.launch({ executablePath: chrome, args: ['--enable-unsafe-swiftshader'] });
const spots = nature ? ['sunny', 'rain'].flatMap(kind => [
  ...[['country', .62], ['trail', .42], ['westLake', .45]].flatMap(([route, t]) =>
    [1, -1].map(dir => ({ name: `${route}-${kind}-${dir}`, route, t, dir, kind }))),
  { name: `bank-${kind}`, x: 519, z: -560, yaw: Math.PI / 2, kind },
]) : [
  { name: 'city', x: 1050, z: 310, yaw: 0, kind: 'sunny' },
  { name: 'lake', route: 'westLake', t: .45, kind: 'rain' },
  { name: 'mountain', route: 'mountainRoad', t: .55, kind: 'sunny' },
  { name: 'valley', route: 'country', t: .62, kind: 'sunny' },
];
try {
  const layouts = process.argv.slice(2);
  for (const layout of layouts.length ? layouts : ['desktop', 'mobile']) {
    assert(['desktop', 'mobile'].includes(layout));
    const metrics = {};
    for (const version of ['before', 'after']) {
      const context = await browser.createBrowserContext();
      try {
        const page = await context.newPage();
        if (layout === 'mobile') await page.emulate(KnownDevices['iPhone 13 landscape']);
        else await page.setViewport({ width: 1120, height: 630 });
        const issues = [];
        page.on('pageerror', e => issues.push(String(e)));
        page.on('console', m => { if (m.type() === 'error' && m.text().includes('THREE')) issues.push(m.text()); });
        await page.evaluateOnNewDocument(() => {
          let seed = 123456;
          Math.random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
        });
        await page.setRequestInterception(true);
        page.on('request', async req => {
          const url = req.url();
          const old = version === 'before' && oldSources.get(new URL(url).pathname);
          if (old) return req.respond({ status: 200, contentType: 'text/javascript', body: old });
          if (threeDir && url.startsWith(cdn)) {
            try {
              return req.respond({ status: 200, contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' },
                body: await readFile(resolve(threeDir, url.slice(cdn.length))) });
            } catch (e) { issues.push(String(e)); return req.abort(); }
          }
          return req.continue();
        });
        await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => window.game && document.querySelector('#menu').style.display === 'flex', { timeout: 60000 });
        await page.waitForFunction(() => !document.getElementById('loading'), { timeout: 60000 });
        await page.evaluate(() => {
          game.startMode('free');
          game.update = () => 0;
          // Isolate the material pass and use the same renderer on both device classes.
          composer.enabled = false;
          [...game.traffic, ...game.ais].forEach(car => { car.group.visible = false; });
          game.player.group.traverse(o => o.layers.set(31));
          for (const id of ['hud', 'controls', 'toast', 'event-prompt']) document.getElementById(id).style.setProperty('display', 'none', 'important');
          const render = renderer.render.bind(renderer);
          renderer.render = (s, c) => {
            if (s === scene && c === camera && window.fixedView) window.fixedView();
            return render(s,c);
          };
        });
        metrics[version] = {};
        for (const spot of spots) {
          await page.evaluate(spot => {
            let { x, z, yaw } = spot;
            if (spot.route) {
              const { curve } = game.world[spot.route];
              ({ x, z } = curve.getPointAt(spot.t));
              const tan = curve.getTangentAt(spot.t);
              yaw = Math.atan2(tan.x, tan.z) + (spot.dir < 0 ? Math.PI : 0);
            }
            game.player.reset({ x, z, y: game.heightAt({ x, z }) }, yaw);
            const V = game.player.pos.constructor, p = game.player.pos.clone();
            const heading = new V(Math.sin(yaw), 0, Math.cos(yaw)), side = new V(heading.z, 0, -heading.x);
            window.fixedView = () => {
              camera.position.copy(p).addScaledVector(heading, -3).addScaledVector(side, 2.7).add(new V(0, 2.4, 0));
              camera.lookAt(p.clone().addScaledVector(heading, 11));
              camera.fov = 59;
              camera.updateProjectionMatrix();
            };
            weather.setLighting('day');
            if (weather.force(spot.kind)) {
              for (let i = 0; i < 450; i++) weather.update(1 / 30, camera.position);
            }
            if (weather.debug().cur !== spot.kind || weather.debug().mix < 1) throw Error(`Weather mismatch: ${spot.name}`);
          }, spot);
          await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
          await page.evaluate(() => {
            const toast = document.getElementById('toast');
            toast.style.setProperty('display', 'none', 'important');
            toast.textContent = '';
          });
          const target = `${out}/${layout}-${spot.name}-${version}.png`;
          await page.screenshot({ path: target });
          metrics[version][spot.name] = await page.evaluate(() => renderer.info.render.calls);
        }
        assert.deepEqual(issues, [], `${layout} ${version}: render errors`);
      } finally { await context.close(); }
    }
    const delta = Object.fromEntries(spots.map(({ name }) => [name, metrics.after[name] - metrics.before[name]]));
    // Scene animation can move a prop through a frustum edge between captures.
    assert(Object.values(delta).every(n => Math.abs(n) <= 1), `${layout}: scene draw call delta ${JSON.stringify(delta)}`);
    console.log(JSON.stringify({ layout, drawCalls: metrics.after, delta }));
  }
} finally {
  await browser.close();
  server.close();
}
