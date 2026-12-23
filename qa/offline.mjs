// qa/offline.mjs — P41 Three.js 本地化离线验收
// 清空测试浏览器缓存、禁用外网（仅允许本机 127.0.0.1 HTTP）且不依赖 THREE_DIR，
// 在桌面与模拟手机两端验证：冷启动、选车、自驾、开启摄影景深并导出 PNG、无外部请求或模块错误。
import { silentArgs, silencePage } from './silent.mjs';
import assert from 'node:assert/strict';
import { createReadStream, existsSync } from 'node:fs';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer, { KnownDevices } from 'puppeteer-core';

const root = fileURLToPath(new URL('..', import.meta.url));
const outDir = join(root, 'shots', 'p41-offline');
const chrome = [process.env.CHROME_BIN,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium',
].find((bin) => bin && existsSync(bin));
assert(chrome, 'Set CHROME_BIN to an installed Chrome or Chromium executable.');

const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.glb': 'model/gltf-binary',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
};

const server = createServer((req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  const file = path === '/' ? 'index.html' : path.slice(1);
  if (file === 'favicon.ico') { res.writeHead(204).end(); return; }
  if (!/^(?:index\.html$|(?:js|css|models|fonts|vendor)\/[\w./-]+$)/.test(file) || file.split('/').includes('..')) {
    res.writeHead(404).end();
    return;
  }
  const stream = createReadStream(join(root, file));
  stream.once('open', () => {
    res.writeHead(200, {
      'Content-Type': types[extname(file)] ?? 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    stream.pipe(res);
  });
  stream.once('error', () => { if (!res.headersSent) res.writeHead(404).end(); else res.destroy(); });
  res.on('close', () => stream.destroy());
});

await mkdir(outDir, { recursive: true });
let browser;
try {
  await new Promise((done, fail) => server.listen(0, '127.0.0.1', done).once('error', fail));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const target = `${origin}/`;
  browser = await puppeteer.launch({
    executablePath: chrome,
    args: [...silentArgs, '--enable-unsafe-swiftshader', '--disable-application-cache'],
  });

  const requested = process.argv.slice(2);
  const layouts = requested.length ? requested : ['desktop', 'mobile'];
  for (const layout of layouts) {
    assert(['desktop', 'mobile'].includes(layout), `Unknown layout: ${layout}`);
    const context = await browser.createBrowserContext();
    try {
      const page = await context.newPage();
      await silencePage(page);
      if (layout === 'mobile') await page.emulate(KnownDevices['iPhone 13 landscape']);
      else await page.setViewport({ width: 960, height: 540 });

      const cdp = await page.createCDPSession();
      await cdp.send('Network.enable');
      await cdp.send('Network.clearBrowserCache');
      await page.setCacheEnabled(false);

      const issues = [];
      const external = [];
      const localOk = new Set();

      page.on('pageerror', (e) => issues.push(`pageerror: ${e.message}`));
      page.on('console', (m) => {
        if (m.type() === 'error') issues.push(`console.error: ${m.text()}`);
      });
      page.on('requestfailed', (req) => {
        issues.push(`requestfailed: ${req.url()} (${req.failure()?.errorText ?? 'unknown'})`);
      });
      page.on('response', (res) => {
        const url = res.url();
        if (url.startsWith(target)) {
          if (res.status() >= 400) issues.push(`HTTP ${res.status()}: ${url}`);
          else localOk.add(url.slice(target.length));
        }
      });

      await page.setRequestInterception(true);
      page.on('request', (req) => {
        const url = req.url();
        if (url.startsWith(target) || url.startsWith('data:') || url.startsWith('blob:')) {
          return req.continue();
        }
        external.push(url);
        return req.abort('internetdisconnected');
      });

      // 1. Cold boot with empty cache and blocked external network
      await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForFunction(() => window.game && document.querySelector('#menu').style.display === 'flex', { timeout: 60000 });
      assert(localOk.has('vendor/three/build/three.module.js'), `${layout}: three.module.js not served locally`);
      assert(localOk.has('vendor/three/examples/jsm/loaders/GLTFLoader.js'), `${layout}: GLTFLoader not served locally`);
      assert(localOk.has('vendor/three/examples/jsm/loaders/DRACOLoader.js'), `${layout}: DRACOLoader not served locally`);
      assert(localOk.has('vendor/three/examples/jsm/postprocessing/EffectComposer.js'), `${layout}: EffectComposer not served locally`);

      // 2. Car select: enter showroom, pick next car, confirm
      await page.evaluate(() => document.getElementById('btn-start').click());
      await page.waitForSelector('#carSelect', { visible: true, timeout: 15000 });
      const initialCar = await page.evaluate(() => document.getElementById('carName').textContent);
      await page.evaluate(() => document.getElementById('btn-carNext').click());
      await page.waitForFunction((prev) => document.getElementById('carName').textContent !== prev, {}, initialCar);
      await page.waitForFunction(() => !document.getElementById('btn-carGo').disabled, { timeout: 60000 });
      const selectedCar = await page.evaluate(() => document.getElementById('carName').textContent);
      await page.evaluate(() => document.getElementById('btn-carGo').click());
      await page.waitForFunction(() => window.game.state === 'running', { timeout: 30000 });

      // 3. Drive forward and verify motion
      const startPos = await page.evaluate(() => [game.player.pos.x, game.player.pos.z]);
      await page.keyboard.down('ArrowUp');
      await page.waitForFunction(
        ([sx, sz]) => Math.hypot(game.player.pos.x - sx, game.player.pos.z - sz) >= 8 && Math.abs(game.player.speed) > 5,
        { timeout: 15000 },
        startPos,
      );
      await page.keyboard.down('ArrowRight');
      await new Promise((r) => setTimeout(r, 250));
      await page.keyboard.up('ArrowRight');
      await page.keyboard.up('ArrowUp');
      const drivenDist = await page.evaluate(([sx, sz]) => Math.hypot(game.player.pos.x - sx, game.player.pos.z - sz), startPos);

      // 4. Pause -> Photo mode -> enable DoF (dynamic BokehPass import) -> export PNG
      await page.keyboard.press('Escape');
      await page.waitForSelector('#pauseMenu', { visible: true, timeout: 10000 });
      await page.evaluate(() => document.getElementById('pause-photo').click());
      await page.waitForSelector('#photo[open]', { timeout: 5000 });

      await page.evaluate(() => document.getElementById('photo-dof').click());
      await page.waitForSelector('#photo-dof[aria-pressed="true"]', { timeout: 15000 });
      await page.waitForFunction(() => Boolean(composer.passes.at(-2)?.uniforms?.focus), { timeout: 15000 });
      assert(localOk.has('vendor/three/examples/jsm/postprocessing/BokehPass.js'), `${layout}: BokehPass not served locally`);
      assert(localOk.has('vendor/three/examples/jsm/shaders/BokehShader.js'), `${layout}: BokehShader not served locally`);

      const dlDir = join(outDir, layout);
      await mkdir(dlDir, { recursive: true });
      const browserCdp = await browser.target().createCDPSession();
      await browserCdp.send('Browser.setDownloadBehavior', {
        behavior: 'allow',
        browserContextId: context.id,
        downloadPath: dlDir,
        eventsEnabled: true,
      });
      const download = new Promise((resolve, reject) => {
        let guid = null;
        let filename = null;
        const timer = setTimeout(() => reject(new Error(`${layout}: PNG download timeout`)), 15000);
        timer.unref();
        browserCdp.on('Browser.downloadWillBegin', (e) => {
          guid = e.guid;
          filename = e.suggestedFilename;
        });
        browserCdp.on('Browser.downloadProgress', (e) => {
          if (guid && e.guid === guid && e.state === 'completed') {
            clearTimeout(timer);
            resolve(filename);
          } else if (guid && e.guid === guid && e.state === 'canceled') {
            clearTimeout(timer);
            reject(new Error(`${layout}: PNG download canceled`));
          }
        });
      });
      await page.evaluate(() => document.getElementById('photo-save').click());
      const filename = await download;
      await browserCdp.detach();
      const pngPath = join(dlDir, filename);
      const png = await readFile(pngPath);
      assert.equal(png.toString('ascii', 1, 4), 'PNG', `${layout}: invalid PNG header`);
      assert(png.length > 10000, `${layout}: PNG too small (${png.length})`);
      await rm(pngPath, { force: true });

      // 5. Exit photo mode cleanly
      await page.keyboard.press('Escape');
      await page.waitForSelector('#pauseMenu', { visible: true, timeout: 5000 });

      assert.deepEqual(external, [], `${layout}: unexpected external requests: ${external.join(', ')}`);
      assert.deepEqual(issues, [], `${layout}: runtime/load issues: ${issues.join('; ')}`);

      console.log(JSON.stringify({
        layout,
        selectedCar,
        drivenDist: Number(drivenDist.toFixed(1)),
        pngBytes: png.length,
        vendorModules: [...localOk].filter((p) => p.startsWith('vendor/three/')).length,
        externalRequests: external.length,
      }));
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  server.close();
}
