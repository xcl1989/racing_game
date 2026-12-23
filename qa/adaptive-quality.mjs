// qa/adaptive-quality.mjs — P42 动态分辨率与自适应画质专项验收
// 覆盖：
// 1. 同一路线（城区主街/北环）对比固定档 vs 自适应档的 P95 帧时间、切档次数与 GPU 资源计数
// 2. 实机运行中短时卡顿不触发反复切档
// 3. 移动横屏 ↔ 竖屏切换后：画布/相机/导出 PNG 截图比例、HUD 与触控按钮边界和无重叠校验
import { silentArgs, silencePage } from './silent.mjs';
import assert from 'node:assert/strict';
import { createReadStream, existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer, { KnownDevices } from 'puppeteer-core';

const root = fileURLToPath(new URL('..', import.meta.url));
const outDir = join(root, 'shots', 'p42-adaptive');
const chrome = [process.env.CHROME_BIN,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium',
].find((bin) => bin && existsSync(bin));
assert(chrome, 'Set CHROME_BIN to an installed Chrome or Chromium executable.');

const threeDir = process.env.THREE_DIR && resolve(process.env.THREE_DIR);
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
};

const server = createServer((req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  const file = path === '/' ? 'index.html' : path.slice(1);
  if (file === 'favicon.ico') { res.writeHead(204).end(); return; }
  if (!/^(?:index\.html$|(?:js|css|models|fonts|vendor)\/[\w./-]+$)/.test(file) || file.split('/').includes('..')) {
    res.writeHead(404).end();
    return;
  }
  let targetPath = join(root, file);
  if (threeDir && file.startsWith('vendor/three/')) {
    const p = resolve(threeDir, file.slice('vendor/three/'.length));
    if (!p.startsWith(threeDir + sep)) { res.writeHead(404).end(); return; }
    targetPath = p;
  }
  const stream = createReadStream(targetPath);
  stream.once('open', () => {
    res.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream' });
    stream.pipe(res);
  });
  stream.once('error', () => { if (!res.headersSent) res.writeHead(404).end(); else res.destroy(); });
  res.on('close', () => stream.destroy());
});

function pngDimensions(buf) {
  assert.equal(buf.toString('ascii', 1, 4), 'PNG', 'expected PNG header');
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))];
}

await mkdir(outDir, { recursive: true });
let browser;
try {
  await new Promise((done, fail) => server.listen(0, '127.0.0.1', done).once('error', fail));
  const target = `http://127.0.0.1:${server.address().port}/`;
  browser = await puppeteer.launch({
    executablePath: chrome,
    args: [...silentArgs, '--enable-unsafe-swiftshader'],
  });

  async function runRoutePass(layout, adaptiveOn) {
    const context = await browser.createBrowserContext();
    try {
      const page = await context.newPage();
      await silencePage(page);
      if (layout === 'mobile') {
        await page.emulate(KnownDevices['iPhone 13 landscape']);
      } else {
        await page.setViewport({ width: 960, height: 540, deviceScaleFactor: 2 });
      }
      const issues = [];
      page.on('pageerror', (e) => issues.push(e.message));
      page.on('console', (m) => { if (m.type() === 'error' && /THREE|WebGL/.test(m.text())) issues.push(m.text()); });
      await page.setRequestInterception(true);
      page.on('request', (req) => {
        const url = req.url();
        if (/^https?:\/\//.test(url) && !url.startsWith(target)) {
          issues.push(`external request: ${url}`);
          return req.abort();
        }
        return req.continue();
      });
      await page.evaluateOnNewDocument((flag) => {
        let seed = 123456;
        Math.random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
        localStorage.setItem('rg_adaptive', flag ? 'on' : 'off');
      }, adaptiveOn);

      await page.goto(target + '#autotest', { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForFunction(() => window.game?.state === 'running' && window.adaptiveQuality, { timeout: 60000 });

      const result = await page.evaluate(async () => {
        const g = window.game;
        const aq = window.adaptiveQuality;
        const mem = () => ({
          geometries: renderer.info.memory.geometries,
          textures: renderer.info.memory.textures,
          programs: renderer.info.programs?.length ?? 0,
        });
        g.player.reset({ x: 1050, y: g.heightAt({ x: 1050, z: 260 }), z: 260 }, 0);
        aq.resetStats();
        const memStart = mem();

        // Drive the same city corridor for ~9.5 s of real rAF frames (warmup + sustained load + settled window)
        const frames = [];
        const dprTrace = [];
        const start = performance.now();
        let last = start;
        await new Promise((resolve) => {
          function tick(now) {
            const dtMs = now - last;
            last = now;
            if (dtMs > 0 && dtMs < 500) {
              frames.push(dtMs);
              dprTrace.push(renderer.getPixelRatio());
            }
            // Keep driving smoothly along the straight corridor
            if (g.player.pos.z > 580) {
              g.player.reset({ x: 1050, y: g.heightAt({ x: 1050, z: 260 }), z: 260 }, 0);
            }
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' }));
            if (now - start >= 9500) {
              window.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowUp' }));
              resolve();
              return;
            }
            requestAnimationFrame(tick);
          }
          requestAnimationFrame(tick);
        });

        const settled = frames.slice(Math.floor(frames.length * 0.4));
        const memEnd = mem();
        const finalDpr = renderer.getPixelRatio();
        const finalStats = aq.stats();

        // Freeze scene updates while cycling all 4 DPR tiers to assert zero render-target leak
        const prevUpdate = g.update;
        const prevEn = aq.enabled;
        g.update = () => 0;
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const memBeforeCycle = mem();
        const cap = aq.capPixelRatio();
        for (const scale of [0.85, 0.72, 0.6, 1.0]) {
          const pr = Math.round(Math.min(cap, Math.max(Math.min(cap, 0.55), cap * scale)) * 100) / 100;
          renderer.setPixelRatio(pr);
          composer.setPixelRatio(pr);
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        }
        const memAfterCycle = mem();
        g.update = prevUpdate;
        aq.setEnabled(prevEn);

        return {
          totalFrames: frames.length,
          allFrames: frames,
          settledFrames: settled,
          finalDpr,
          minDpr: Math.min(...dprTrace),
          maxDpr: Math.max(...dprTrace),
          stats: finalStats,
          memStart,
          memEnd,
          memBeforeCycle,
          memAfterCycle,
        };
      });

      assert.deepEqual(issues, [], `${layout} adaptive=${adaptiveOn}: issues`);
      assert(result.maxDpr <= result.stats.capPixelRatio + 1e-4, `${layout}: exceeded manual cap`);
      assert.equal(result.memAfterCycle.geometries, result.memBeforeCycle.geometries,
        `${layout}: geometry leak across DPR resize cycle (${result.memBeforeCycle.geometries} -> ${result.memAfterCycle.geometries})`);
      assert.equal(result.memAfterCycle.textures, result.memBeforeCycle.textures,
        `${layout}: texture leak across DPR resize cycle (${result.memBeforeCycle.textures} -> ${result.memAfterCycle.textures})`);

      return {
        layout,
        adaptive: adaptiveOn,
        frames: result.totalFrames,
        allP50Ms: Number(percentile(result.allFrames, 0.5).toFixed(2)),
        allP95Ms: Number(percentile(result.allFrames, 0.95).toFixed(2)),
        settledP50Ms: Number(percentile(result.settledFrames, 0.5).toFixed(2)),
        settledP95Ms: Number(percentile(result.settledFrames, 0.95).toFixed(2)),
        capDpr: result.stats.capPixelRatio,
        minDpr: result.minDpr,
        finalDpr: result.finalDpr,
        level: result.stats.level,
        downShifts: result.stats.downShifts,
        upShifts: result.stats.upShifts,
        shifts: result.stats.shifts,
        memStart: result.memStart,
        memEnd: result.memEnd,
      };
    } finally {
      await context.close();
    }
  }

  async function verifyOrientationAndScreenshots() {
    const context = await browser.createBrowserContext();
    try {
      const page = await context.newPage();
      await silencePage(page);
      const landscape = KnownDevices['iPhone 13 landscape'];
      const portrait = KnownDevices['iPhone 13'];
      await page.emulate(landscape);

      const issues = [];
      page.on('pageerror', (e) => issues.push(e.message));
      page.on('console', (m) => { if (m.type() === 'error' && /THREE|WebGL/.test(m.text())) issues.push(m.text()); });
      await page.setRequestInterception(true);
      page.on('request', (req) => {
        const url = req.url();
        if (/^https?:\/\//.test(url) && !url.startsWith(target)) {
          issues.push(`external request: ${url}`);
          return req.abort();
        }
        return req.continue();
      });
      await page.goto(target + '#autotest', { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForFunction(() => window.game?.state === 'running', { timeout: 60000 });

      const browserCdp = await browser.target().createCDPSession();
      const dlDir = join(outDir, 'orient-dl');
      await mkdir(dlDir, { recursive: true });
      await browserCdp.send('Browser.setDownloadBehavior', {
        behavior: 'allow',
        browserContextId: context.id,
        downloadPath: dlDir,
        eventsEnabled: true,
      });

      const results = [];
      const steps = [
        { name: 'landscape-1', device: landscape },
        { name: 'portrait', device: portrait },
        { name: 'landscape-2', device: landscape },
      ];

      for (const step of steps) {
        await page.setViewport(step.device.viewport);
        await page.evaluate(() => {
          window.dispatchEvent(new Event('orientationchange'));
          window.dispatchEvent(new Event('resize'));
        });
        await new Promise((r) => setTimeout(r, 180));

        const layoutInfo = await page.evaluate(() => {
          const vw = window.innerWidth, vh = window.innerHeight;
          const rect = (id) => {
            const el = document.getElementById(id);
            const r = el.getBoundingClientRect();
            return { id, x: r.x, y: r.y, r: r.right, b: r.bottom, w: r.width, h: r.height };
          };
          const inBounds = (box) => box.w > 0 && box.h > 0 && box.x >= -1 && box.y >= -1 && box.r <= vw + 1 && box.b <= vh + 1;
          const overlaps = (a, b) => a.x < b.r - 1 && a.r > b.x + 1 && a.y < b.b - 1 && a.b > b.y + 1;

          const infoPanel = rect('info-panel');
          const mapHud = rect('map-hud');
          const touchButtons = ['btn-steer-left', 'btn-steer-right', 'btn-brake', 'btn-gas', 'btn-auto'].map(rect);
          const allBoxes = [infoPanel, mapHud, ...touchButtons];
          const outOfBounds = allBoxes.filter((b) => !inBounds(b)).map((b) => b.id);
          const collisions = [];
          for (let i = 0; i < allBoxes.length; i++) {
            for (let j = i + 1; j < allBoxes.length; j++) {
              if (overlaps(allBoxes[i], allBoxes[j])) collisions.push(`${allBoxes[i].id}×${allBoxes[j].id}`);
            }
          }
          const cv = renderer.domElement;
          const cvRect = cv.getBoundingClientRect();
          return {
            vw, vh,
            viewAspect: vw / vh,
            camAspect: camera.aspect,
            canvasCss: [cvRect.width, cvRect.height],
            canvasPx: [cv.width, cv.height],
            canvasAspect: cv.width / cv.height,
            dpr: renderer.getPixelRatio(),
            outOfBounds,
            collisions,
          };
        });

        assert.deepEqual(layoutInfo.outOfBounds, [], `${step.name}: HUD/touch out of viewport`);
        assert.deepEqual(layoutInfo.collisions, [], `${step.name}: HUD/touch overlap`);
        assert(Math.abs(layoutInfo.camAspect - layoutInfo.viewAspect) < 0.02, `${step.name}: camera aspect mismatch`);
        assert(Math.abs(layoutInfo.canvasAspect - layoutInfo.viewAspect) < 0.02, `${step.name}: canvas pixel aspect mismatch`);

        // Enter Photo Mode, export PNG, inspect PNG IHDR aspect ratio
        await page.keyboard.press('Escape');
        await page.waitForSelector('#pauseMenu', { visible: true, timeout: 5000 });
        await page.evaluate(() => document.getElementById('pause-photo').click());
        await page.waitForSelector('#photo[open]', { timeout: 5000 });
        await new Promise((r) => setTimeout(r, 80));

        const download = new Promise((resolve, reject) => {
          let guid = null;
          let filename = null;
          const timer = setTimeout(() => reject(new Error(`${step.name}: PNG timeout`)), 15000);
          timer.unref();
          const onBegin = (e) => { guid = e.guid; filename = e.suggestedFilename; };
          const onProg = (e) => {
            if (guid && e.guid === guid && e.state === 'completed') {
              clearTimeout(timer);
              browserCdp.off('Browser.downloadWillBegin', onBegin);
              browserCdp.off('Browser.downloadProgress', onProg);
              resolve(filename);
            }
          };
          browserCdp.on('Browser.downloadWillBegin', onBegin);
          browserCdp.on('Browser.downloadProgress', onProg);
        });
        await page.evaluate(() => document.getElementById('photo-save').click());
        const filename = await download;
        const pngPath = join(dlDir, filename);
        const png = await readFile(pngPath);
        const dims = pngDimensions(png);
        const pngAspect = dims.width / dims.height;
        assert(Math.abs(pngAspect - layoutInfo.viewAspect) < 0.02,
          `${step.name}: PNG aspect ${pngAspect.toFixed(3)} != viewport ${layoutInfo.viewAspect.toFixed(3)}`);
        await rm(pngPath, { force: true });

        // Exit Photo Mode and resume driving
        await page.keyboard.press('Escape');
        await page.waitForSelector('#pauseMenu', { visible: true, timeout: 5000 });
        await page.evaluate(() => document.getElementById('btn-resume').click());
        await page.waitForFunction(() => window.game.state === 'running', { timeout: 5000 });

        results.push({
          step: step.name,
          viewport: `${layoutInfo.vw}x${layoutInfo.vh}`,
          canvasPx: `${layoutInfo.canvasPx[0]}x${layoutInfo.canvasPx[1]}`,
          pngPx: `${dims.width}x${dims.height}`,
          aspectDiff: Number(Math.abs(pngAspect - layoutInfo.viewAspect).toFixed(4)),
          outOfBounds: layoutInfo.outOfBounds.length,
          collisions: layoutInfo.collisions.length,
        });
      }

      await browserCdp.detach();
      assert.deepEqual(issues, [], `orientation test issues: ${issues.join('; ')}`);
      return results;
    } finally {
      await context.close();
    }
  }

  const report = {
    desktop: {
      fixed: await runRoutePass('desktop', false),
      adaptive: await runRoutePass('desktop', true),
    },
    mobile: {
      fixed: await runRoutePass('mobile', false),
      adaptive: await runRoutePass('mobile', true),
    },
    orientation: await verifyOrientationAndScreenshots(),
  };

  assert.equal(report.desktop.fixed.shifts, 0, 'fixed desktop must have 0 shifts');
  assert.equal(report.mobile.fixed.shifts, 0, 'fixed mobile must have 0 shifts');
  assert(report.desktop.adaptive.shifts <= 3, `desktop adaptive thrashing (${report.desktop.adaptive.shifts} shifts)`);
  assert(report.mobile.adaptive.shifts <= 3, `mobile adaptive thrashing (${report.mobile.adaptive.shifts} shifts)`);

  await writeFile(join(outDir, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser?.close();
  server.close();
}
