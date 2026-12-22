// qa/city-life.mjs — P38 城市生活专项截图与夜间招牌不过曝核验
// 用法：node qa/city-life.mjs [desktop|mobile]（默认 desktop）
import { silentArgs, silencePage } from './silent.mjs';
import assert from 'node:assert/strict';
import { existsSync, createReadStream } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer, { KnownDevices } from 'puppeteer-core';

const root = fileURLToPath(new URL('..', import.meta.url));
const outDir = join(root, 'shots', 'p38-city-life');
const chrome = [process.env.CHROME_BIN,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium',
].find((bin) => bin && existsSync(bin));
assert(chrome, 'Set CHROME_BIN to an installed Chrome or Chromium executable.');
const cdn = 'https://cdn.jsdelivr.net/npm/three@0.160.0/';
const threeDir = process.env.THREE_DIR && resolve(process.env.THREE_DIR);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };

const server = createServer((req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  const file = path === '/' ? 'index.html' : path.slice(1);
  if (!/^(?:index\.html$|(?:js|css|models|fonts)\/[\w./-]+$)/.test(file) || file.split('/').includes('..')) {
    res.writeHead(404).end();
    return;
  }
  const stream = createReadStream(join(root, file));
  stream.once('open', () => { res.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream' }); stream.pipe(res); });
  stream.once('error', () => { if (!res.headersSent) res.writeHead(404).end(); else res.destroy(); });
  res.on('close', () => stream.destroy());
});

await mkdir(outDir, { recursive: true });
let browser;
try {
  await new Promise((done, fail) => server.listen(0, '127.0.0.1', done).once('error', fail));
  browser = await puppeteer.launch({ executablePath: chrome, args: [...silentArgs, '--enable-unsafe-swiftshader'] });
  const target = `http://127.0.0.1:${server.address().port}/`;
  const layout = process.argv[2] ?? 'desktop';
  const page = await browser.newPage();
  await silencePage(page);
  if (layout === 'mobile') await page.emulate(KnownDevices['iPhone 13 landscape']);
  else await page.setViewport({ width: 960, height: 540 });
  await page.setRequestInterception(true);
  page.on('request', async (req) => {
    const url = req.url();
    if (url.startsWith('https://fonts.')) return req.abort();
    if (threeDir && url.startsWith(cdn)) {
      const p = resolve(threeDir, url.slice(cdn.length));
      if (p.startsWith(threeDir + sep)) {
        try { return req.respond({ status: 200, contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' }, body: await readFile(p) }); } catch {}
      }
      return req.abort();
    }
    return req.continue();
  });
  const issues = [];
  page.on('pageerror', (e) => issues.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && /THREE|WebGL/.test(m.text())) issues.push(m.text()); });
  await page.evaluateOnNewDocument(() => {
    let seed = 123456;
    Math.random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  });

  await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.game && document.querySelector('#menu').style.display === 'flex', { timeout: 60000 });
  await page.waitForFunction(() => Object.values(window.carDebug.templates).filter(Boolean).length === 11, { timeout: 60000 });

  // 1. 白天城区主街：将一辆公交与一辆出租车摆在前方车道中，同时展示行人、长椅、垃圾桶、自行车架与户外座位
  const dayStats = await page.evaluate(async () => {
    game.startMode('free');
    game.state = 'running';
    document.querySelectorAll('#hud,#mobileCtrl,#minimap,#toast').forEach((el) => { if (el) el.style.visibility = 'hidden'; });
    weather.setLighting('day');
    weather.force('sunny');
    for (let i = 0; i < 450; i++) weather.update(1 / 30, game.player.pos);
    // 找一个含户外咖啡座与商铺的沿街位置
    const furn = window.cityLife.furniture.items;
    const cafe = furn.find((it) => it.kind === 'cafeSeat');
    const bus = game.traffic.find((c) => c.group.userData.trafficRole === 'bus');
    const taxi = game.traffic.find((c) => c.group.userData.trafficRole === 'taxi');
    // 停在东西向主街（z=350 或 220），正对公交、出租车与路边人行道设施
    game.player.reset({ x: 960, y: 0.05, z: 350 }, Math.PI / 2);
    // 冻结车流仅用于定点合影取景
    game.update = () => 0;
    if (bus) { bus.group.visible = true; bus.group.position.set(984, 0.05, 347.2); bus.group.rotation.set(0, Math.PI / 2, 0); }
    if (taxi) { taxi.group.visible = true; taxi.group.position.set(976, 0.05, 352.6); taxi.group.rotation.set(0, -Math.PI / 2, 0); }
    for (let i = 0; i < 8; i++) await new Promise((r) => requestAnimationFrame(r));
    return {
      cafeCount: furn.filter((x) => x.kind === 'cafeSeat').length,
      benchCount: furn.filter((x) => x.kind === 'bench').length,
      binCount: furn.filter((x) => x.kind === 'bin').length,
      rackCount: furn.filter((x) => x.kind === 'bikeRack').length,
      peds: window.cityLife.pedestrians.count,
      cafeSample: cafe ? { x: +cafe.x.toFixed(1), z: +cafe.z.toFixed(1) } : null,
    };
  });
  await page.screenshot({ path: join(outDir, `${layout}-day-avenue.png`) });

  // 2. 白天咖啡座近景（沿横街面向沿街店铺退界广场与行人）
  await page.evaluate(async () => {
    const shops = scene.getObjectByName('neighbourhood-shops')?.userData?.shops ?? [];
    const s = shops.find((x) => x.label === 1) ?? shops[0];
    if (s) {
      const roadZ = s.z + s.side * 9.5;
      game.player.reset({ x: s.x - 14, y: 0.05, z: roadZ }, Math.atan2(14, s.z - roadZ));
      for (let i = 0; i < 8; i++) await new Promise((r) => requestAnimationFrame(r));
    }
  });
  await page.screenshot({ path: join(outDir, `${layout}-day-shops-cafe.png`) });

  // 3. 夜间沿街商铺分组亮度与招牌防过曝检查
  const nightStats = await page.evaluate(async () => {
    weather.setLighting('night');
    for (let i = 0; i < 950 && weather.night < 0.995; i++) weather.update(1 / 30, game.player.pos);
    nightDriving.sync();
    // 面向包含多间沿街店铺的长街（x=960, z=350 望向东侧商业街与公交/出租车）
    game.player.reset({ x: 960, y: 0.05, z: 350 }, Math.PI / 2);
    for (let i = 0; i < 10; i++) await new Promise((r) => requestAnimationFrame(r));
    // 读取夜间画面顶部 65%（含商铺招牌区）中过曝白像素（RGB 均 >= 250）比例
    const gl = renderer.getContext();
    composer.render();
    const W = gl.drawingBufferWidth, H = gl.drawingBufferHeight;
    const buf = new Uint8Array(W * H * 4);
    gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    let blown = 0, total = 0;
    for (let y = Math.floor(H * 0.35); y < Math.floor(H * 0.85); y += 2) {
      for (let x = 0; x < W; x += 2) {
        const k = (y * W + x) * 4;
        total++;
        if (buf[k] >= 250 && buf[k + 1] >= 250 && buf[k + 2] >= 250) blown++;
      }
    }
    return { night: +weather.night.toFixed(2), blownPct: +(blown / Math.max(1, total) * 100).toFixed(3) };
  });
  await page.screenshot({ path: join(outDir, `${layout}-night-avenue.png`) });

  // 4. 夜间商铺近景：正面直视招牌与分组亮度差异
  await page.evaluate(async () => {
    const shops = scene.getObjectByName('neighbourhood-shops')?.userData?.shops ?? [];
    const s = shops.find((x) => x.label === 1 && x.group === 'late') ?? shops[0];
    if (s) {
      const roadZ = s.z + s.side * 10;
      game.player.reset({ x: s.x - 13, y: 0.05, z: roadZ }, Math.atan2(13, s.z - roadZ));
      for (let i = 0; i < 10; i++) await new Promise((r) => requestAnimationFrame(r));
    }
  });
  await page.screenshot({ path: join(outDir, `${layout}-night-shops.png`) });

  assert.deepEqual(issues, [], `${layout}: browser errors: ${issues.join('; ')}`);
  assert(nightStats.blownPct < 0.25, `night signage overexposed: ${nightStats.blownPct}%`);
  console.log(JSON.stringify({ layout, dayStats, nightStats }, null, 2));
} finally {
  await browser?.close();
  server.close();
}
