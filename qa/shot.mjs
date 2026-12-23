import { existsSync, createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer, { KnownDevices } from 'puppeteer-core';
const root = fileURLToPath(new URL('..', import.meta.url));
const chrome = process.env.CHROME_BIN ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const threeDir = process.env.THREE_DIR && resolve(process.env.THREE_DIR);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };
const server = createServer((req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  const file = path === '/' ? 'index.html' : path.slice(1);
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
const browser = await puppeteer.launch({ executablePath: chrome, args: ['--autoplay-policy=no-user-gesture-required', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 720 });
await page.setRequestInterception(true);
page.on('request', (req) => {
  const url = req.url();
  if (/^https?:\/\//.test(url) && !url.startsWith(target)) return req.abort();
  return req.continue();
});
await page.goto(target, { waitUntil: 'domcontentloaded' });
await page.evaluate((a) => { window.__shotArgs = a; }, { route: process.argv[3] ?? 'country', pick: +(process.argv[4] ?? 0) });
await page.waitForFunction(() => window.game && document.querySelector('#menu').style.display === 'flex', { timeout: 60000 });
await page.waitForFunction(() => Object.values(window.carDebug.templates).filter(Boolean).length === 11, { timeout: 60000 });
await page.evaluate(() => new Promise((r) => setTimeout(r, 400)));
const tag = process.argv[2] ?? 'p15';
const shots = await page.evaluate(async () => {
  const g = window.game;
  const { trafficTargets } = await import('/js/traffic.js');
  g.startMode('free');
  g.traffic.forEach((c) => { c.group.visible = true; });
  for (let i = 0; i < 600; i++) { g.world.update(1 / 30); trafficTargets(g.traffic, g.world.lights, g.world.signalAt, 0.5); for (const c of g.traffic) c.updateTraffic(1 / 30, c.route); }
  // 把玩家藏起来，相机直接环绕乡道 SUV 拍 3/4 前视
  const { route: routeName, pick } = window.__shotArgs;
  const route = routeName === 'lake' ? g.world.approachTraffic.lake : g.world[routeName];
  const suv = g.traffic.filter((c) => c.route === route)[pick];
  // 冻结主循环的游戏逻辑与追尾相机，由本脚本控制机位（每帧 render 前重设相机）
  g.update = () => 0;
  g.player.group.visible = false;
  const V = g.player.pos.constructor;
  window.__freezeCam = () => {
    const tan = new V(Math.sin(suv.yaw), 0, Math.cos(suv.yaw));
    const side = new V(tan.z, 0, -tan.x);
    window.camera.position.copy(suv.pos).addScaledVector(tan, 7).addScaledVector(side, 5).add(new V(0, 2.6, 0));
    window.camera.lookAt(suv.pos.clone().add(new V(0, 0.8, 0)));
    g.player.group.visible = false;
    window.renderer.info.autoReset = false; window.renderer.info.reset();
  };
  window.composer.render = ((orig) => function (...a) { window.__freezeCam(); return orig.apply(this, a); })(window.composer.render.bind(window.composer));
  window.__freezeCam();
  return { suv: !!suv, suvDraws: suv ? (() => { let d = 0; suv.group.traverse((m) => { if (m.isMesh) d += 1; }); return d; })() : 0 };
});
// 让渲染循环跑几帧
await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
await page.screenshot({ path: `shots/${tag}-${process.argv[3] ?? 'country'}.png` });
console.log(JSON.stringify(shots));
await browser.close(); server.close();
