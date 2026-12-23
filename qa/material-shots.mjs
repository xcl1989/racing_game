// Compare the pre-upgrade shaders with current shaders at fixed cameras.
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import puppeteer, { KnownDevices } from 'puppeteer-core';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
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
const forest = process.env.FOREST_SHOTS === '1';
const nature = process.env.NATURE_SHOTS === '1';
const baseRef = process.env.MATERIAL_BASE_REF ?? (forest ? 'd1a5ab9' : nature ? '57431fd' : 'eccd7ac');
const out = forest ? 'shots/p36' : nature ? 'shots/p23' : 'shots/p20-materials';
const modules = forest ? ['scenery.js', 'wildland.js', 'lake-detail.js'] : nature ? ['roads.js', 'lake-detail.js', 'water.js', 'scenery.js'] : ['roads.js', 'world-surface-finish.js'];
const oldSources = new Map();
for (const name of modules) {
  const source = nature && process.env.NATURE_BASE_DIR ? await readFile(resolve(process.env.NATURE_BASE_DIR, name)) :
    execFileSync('git', ['show', `${baseRef}:js/${name}`], { cwd: root });
  oldSources.set(`/js/${name}`, source);
}
await mkdir(out, { recursive: true });
await new Promise((d) => server.listen(0, '127.0.0.1', d));
const browser = await puppeteer.launch({ executablePath: chrome, args: ['--enable-unsafe-swiftshader'] });
const spots = forest ? ['sunny','rain'].flatMap(kind => [
  { name:`lake-${kind}`, x:457, z:-455, grove:true, kind },
  { name:`mountain-${kind}`, route:'mountainRoad', t:.55, kind },
]) : nature ? ['sunny', 'rain'].flatMap(kind => [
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
    const metrics = {}, vegetation = {};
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
        const target = `http://127.0.0.1:${server.address().port}/`;
        await page.setRequestInterception(true);
        page.on('request', req => {
          const url = req.url();
          if (/^https?:\/\//.test(url) && !url.startsWith(target)) { issues.push(`external request: ${url}`); return req.abort(); }
          const old = version === 'before' && oldSources.get(new URL(url).pathname);
          if (old) return req.respond({ status: 200, contentType: 'text/javascript', body: old });
          return req.continue();
        });
        await page.goto(target, { waitUntil: 'domcontentloaded' });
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
        if (forest) await page.evaluate(() => {
          // Count the upgraded batches separately from traffic, birds and other scene noise.
          const before = scene.onBeforeRender;
          scene.onBeforeRender = function(...args) {
            before.apply(this,args);
            if (args[2] === camera) window.forestCalls = 0;
          };
          scene.traverse(o => {
            if (!['mirror-lake-trunks','mirror-lake-broadleaf','mirror-lake-conifers','forest-pine-sprays'].includes(o.name)) return;
            const draw = o.onBeforeRender;
            o.onBeforeRender = function(...args) {
              if (args[2] === camera && this.count) window.forestCalls++;
              draw.apply(this,args);
            };
          });
        });
        vegetation[version] = {};
        metrics[version] = {};
        for (const spot of spots) {
          await page.evaluate(spot => {
            let { x, z, yaw } = spot;
            if (spot.grove) {
              const trees = scene.getObjectByName('mirror-lake-conifers');
              const m = trees.matrix.clone();
              let best = Infinity;
              for (let i=0; i<trees.count; i++) {
                trees.getMatrixAt(i,m);
                const d = Math.hypot(m.elements[12]-spot.x,m.elements[14]-spot.z);
                if (d < best) {
                  best = d; x = m.elements[12]; z = m.elements[14]-9; yaw = 0;
                }
              }
            }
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
              camera.lookAt(p.clone().addScaledVector(heading, 11).add(new V(0, spot.grove ? 3 : 0, 0)));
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
          if (forest && version === 'after') {
            const count = await page.evaluate(() => scene.getObjectByName('forest-pine-sprays')?.count ?? 0);
            assert(layout === 'desktop' ? count > 0 : count === 0, `${layout} ${spot.name}: ${count} sprays`);
          }
          const target = `${out}/${layout}-${spot.name}-${version}.png`;
          await page.screenshot({ path: target });
          if (forest) vegetation[version][spot.name] = await page.evaluate(() => window.forestCalls);
          metrics[version][spot.name] = await page.evaluate(() => renderer.info.render.calls);
        }
        assert.deepEqual(issues, [], `${layout} ${version}: render errors`);
      } finally { await context.close(); }
    }
    const delta = Object.fromEntries(spots.map(({ name }) => [name, metrics.after[name] - metrics.before[name]]));
    // Scene animation can move a prop through a frustum edge between captures.
    if (forest) {
      for (const {name} of spots) {
        const extra = vegetation.after[name] - vegetation.before[name];
        assert.equal(extra, layout === 'desktop' ? 1 : 0, `${layout} ${name}: forest draws`);
      }
      console.log({vegetation});
    } else assert(Object.values(delta).every(n => Math.abs(n) <= 1), `${layout}: scene draw call delta ${JSON.stringify(delta)}`);
    console.log(JSON.stringify({ layout, drawCalls: metrics.after, delta }));
  }
} finally {
  await browser.close();
  server.close();
}
