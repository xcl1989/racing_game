// qa/render-budget.mjs — P15 渲染预算：同机位、同种子下比较车流替换前后的 draw call。
// 用法：node qa/render-budget.mjs [desktop|mobile]
// 输出：每台车流的批次中位数/最大值；沿 highway/city/country 各 3 个机位的 render.calls 与视野内车流批次。
// 对比方法：git stash push -- js/ 跑一次基线，git stash pop 再跑一次当前版本。
import assert from 'node:assert/strict';
import { existsSync, createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer, { KnownDevices } from 'puppeteer-core';

const root = fileURLToPath(new URL('..', import.meta.url));
const chrome = [process.env.CHROME_BIN,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium',
].find((bin) => bin && existsSync(bin));
assert(chrome, 'Set CHROME_BIN to an installed Chrome or Chromium executable.');
const cdn = 'https://cdn.jsdelivr.net/npm/three@0.160.0/';
const threeDir = process.env.THREE_DIR && resolve(process.env.THREE_DIR);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm' };
const server = createServer((req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  const file = path === '/' ? 'index.html' : path.slice(1);
  if (!/^(?:index\.html$|(?:js|css|models)\/[\w./-]+$)/.test(file) || file.split('/').includes('..')) { res.writeHead(404).end(); return; }
  const stream = createReadStream(join(root, file));
  stream.once('open', () => { res.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream' }); stream.pipe(res); });
  stream.once('error', () => { if (!res.headersSent) res.writeHead(404).end(); else res.destroy(); });
  res.on('close', () => stream.destroy());
});

let browser;
try {
  await new Promise((done, fail) => server.listen(0, '127.0.0.1', done).once('error', fail));
  browser = await puppeteer.launch({ executablePath: chrome, args: ['--autoplay-policy=no-user-gesture-required', '--enable-unsafe-swiftshader'] });
  const layout = process.argv[2] ?? 'mobile';
  const page = await browser.newPage();
  if (layout === 'mobile') await page.emulate(KnownDevices['iPhone 13 landscape']);
  else await page.setViewport({ width: 900, height: 560 });
  await page.setRequestInterception(true);
  page.on('request', async (req) => {
    const url = req.url();
    if (url.startsWith('https://fonts.googleapis.com/') || url.startsWith('https://fonts.gstatic.com/')) return req.abort();
    if (threeDir && url.startsWith(cdn)) {
      const path = resolve(threeDir, url.slice(cdn.length));
      if (path.startsWith(threeDir + sep)) {
        try { return req.respond({ status: 200, contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' }, body: await readFile(path) }); }
        catch { /* fall through */ }
      }
      return req.abort();
    }
    return req.continue();
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.game && document.querySelector('#menu').style.display === 'flex', { timeout: 60000 });
  await page.waitForFunction(() => Object.values(window.carDebug.templates).filter(Boolean).length === 11, { timeout: 60000 });
  await page.evaluate(() => new Promise((r) => setTimeout(r, 300)));

  const result = await page.evaluate(async () => {
    const g = window.game;
    const { trafficTargets } = await import('/js/traffic.js');
    const countDraws = (group) => { let d = 0; group.traverse((m) => { if (m.isMesh) d += Array.isArray(m.material) ? m.geometry.groups.length : 1; }); return d; };
    const trafficDraws = g.traffic.reduce((s, c) => s + countDraws(c.group), 0);
    const perCar = g.traffic.map((c) => countDraws(c.group));
    // 进入漫游并让车流跑 20s 到稳态，再冻结（避免采样期间位置漂移）
    g.startMode('free');
    g.traffic.forEach((c) => { c.group.visible = true; });
    for (let i = 0; i < 600; i++) {
      g.world.update(1 / 30);
      trafficTargets(g.traffic, g.world.lights, g.world.signalAt, 0.5);
      for (const c of g.traffic) c.updateTraffic(1 / 30, c.route);
    }
    // 采样机位：沿 highway/cityRoute/country 各取 3 个点，相机放在路面上方朝路线切线
    const info = window.renderer.info;
    info.autoReset = false;
    const spots = [];
    const V = g.player.pos.constructor;
    const addSpots = (route, label) => {
      for (const f of [0.15, 0.5, 0.85]) {
        const pos = route.curve.getPointAt(f);
        const tan = route.curve.getTangentAt(f).setY(0).normalize();
        pos.y = g.world.heightAt(pos);
        spots.push({ label, pos: pos.clone().add(new V(0, 4, 0)), tan });
      }
    };
    addSpots(g.world.highway, 'highway');
    addSpots(g.world.cityRoute, 'city');
    addSpots(g.world.country, 'country');
    const cam = window.camera;
    const perSpot = [];
    for (const spot of spots) {
      // 玩家与太阳目标也移到采样点，让阴影相机与基线一致
      g.player.pos.copy(spot.pos);
      g.player.group.position.copy(spot.pos);
      window.scene.getObjectByProperty('isDirectionalLight', true)?.target.position.copy(spot.pos);
      cam.position.copy(spot.pos);
      cam.lookAt(spot.pos.clone().addScaledVector(spot.tan, 30));
      cam.updateMatrixWorld(true);
      // 视锥内车流及其批次（直接计数，隔离场景噪声）
      const THREE = await import('three');
      const f = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
      const visCars = g.traffic.filter((c) => { const b = new THREE.Box3().setFromObject(c.group); return f.intersectsBox(b); });
      const visDraws = visCars.reduce((s, c) => s + countDraws(c.group), 0);
      const calls = [];
      for (let i = 0; i < 8; i++) {
        info.reset();
        window.composer.enabled ? window.composer.render() : window.renderer.render(window.scene, cam);
        calls.push(info.render.calls);
      }
      calls.sort((a, b) => a - b);
      perSpot.push({ spot: spot.label, calls: calls[calls.length >> 1], visCars: visCars.length, visDraws });
    }
    info.autoReset = true;
    g.toMenu();
    perCar.sort((a, b) => a - b);
    return { layout: null, traffic: g.traffic.length, trafficDraws, perCarMedian: perCar[perCar.length >> 1], perCarMax: perCar.at(-1), perSpot };
  });
  result.layout = layout;
  console.log(JSON.stringify(result));
  await page.close();
} finally {
  await browser?.close();
  server.close();
}
