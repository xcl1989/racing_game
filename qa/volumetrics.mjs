// qa/volumetrics.mjs — P37 体积光与薄雾专项验收、前后对照截图与软件渲染开销对比
// 用法：node qa/volumetrics.mjs [desktop|mobile]（默认双端全跑）
// 覆盖：黄昏逆光（河谷桥头 + 城区信号路口 + 镜湖薄雾）与夜雨（城区信号路口车灯体积光）
import { silentArgs, silencePage } from './silent.mjs';
import assert from 'node:assert/strict';
import { existsSync, createReadStream } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer, { KnownDevices } from 'puppeteer-core';

const root = fileURLToPath(new URL('..', import.meta.url));
const outDir = join(root, 'shots', 'p37-volumetrics');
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
  const requested = process.argv.slice(2);
  const layouts = requested.length ? requested : ['desktop', 'mobile'];
  const allResults = [];

  for (const layout of layouts) {
    assert(['desktop', 'mobile'].includes(layout), `Unknown layout: ${layout}`);
    const context = await browser.createBrowserContext();
    try {
      const page = await context.newPage();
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

      // 停住自由漫游中车流漂移以保证 OFF/ON 同帧严格可比
      const wiring = await page.evaluate(() => {
        const g = window.game;
        g.startMode('free');
        g.state = 'running';
        g.traffic.forEach((c) => { c.group.visible = false; });
        const sky = scene.getObjectByName('Atmosphere');
        const shafts = scene.getObjectByName('volumetric-sun-shafts');
        const mist = scene.getObjectByName('volumetric-valley-mist');
        const cones = scene.getObjectByName('player-headlight-cones');
        if (!shafts || !mist || !cones) throw Error('missing volumetric meshes');
        if (!shafts.userData.skipGBuffer || !mist.userData.skipGBuffer || !cones.userData.skipGBuffer) {
          throw Error('volumetric meshes must skip GTAO G-Buffer');
        }
        if (shafts.material.uniforms.lightDir !== sky.material.uniforms.lightDir) throw Error('shafts must share sky lightDir');
        if (shafts.material.uniforms.density !== sky.material.uniforms.density) throw Error('shafts must share sky density');
        if (mist.material.uniforms.lightDir !== sky.material.uniforms.lightDir) throw Error('mist must share sky lightDir');
        if (mist.material.uniforms.density !== sky.material.uniforms.density) throw Error('mist must share sky density');
        if (cones.material.uniforms.density !== sky.material.uniforms.density) throw Error('cones must share sky density');
        return { ok: true, shaftTris: shafts.geometry.index.count / 3, mistTris: mist.geometry.index.count / 3, coneTris: cones.geometry.index.count / 3 };
      });

      const views = [
        {
          id: 'dusk-backlit-city',
          lighting: 'dusk',
          weatherType: 'sunny',
          // 城区主街西侧朝东直视红绿灯路口 (930, 350) 与低角度黄昏太阳 (+0.8, +0.6)
          car: { x: 892, y: 0.05, z: 350, yaw: Math.PI / 2 },
        },
        {
          id: 'dusk-valley-mist',
          lighting: 'dusk',
          weatherType: 'sunny',
          // 落霞河谷西岸道路朝东过桥，黄昏逆光 + 河谷薄雾 + 桥面道路
          car: { x: -992, y: 0.5, z: 62, yaw: Math.PI / 2 },
          snapRoute: 'country',
        },
        {
          id: 'dusk-lake-mist',
          lighting: 'dusk',
          weatherType: 'cloudy',
          // 镜湖西侧朝镜湖水面与太阳方向望去
          car: { x: 505, y: 0.6, z: -675, yaw: Math.atan2(0.8, 0.6) },
        },
        {
          id: 'night-rain-city',
          lighting: 'night',
          weatherType: 'rain',
          // 夜雨城区主街直视 (1050, 480) 红绿灯、斑马线与双黄线，玩家车头灯开启
          car: { x: 1050, y: 0.05, z: 444, yaw: 0 },
        },
        {
          id: 'night-rain-country',
          lighting: 'night',
          weatherType: 'rain',
          // 夜雨乡道无路灯路段：清晰检视双车灯体积光锥与湿路标线/路界
          car: { x: -992, y: 0.5, z: 62, yaw: Math.PI / 2 },
          snapRoute: 'country',
        },
      ];

      const viewStats = [];
      for (const v of views) {
        // 先稳定天气、光照与真实追尾相机，再在同步帧内交替测 OFF / ON 开销（各 6 次含 readPixels）
        await page.evaluate(async (cfg) => {
          const g = window.game;
          const w = window.weather;
          const THREE = await import('three');
          w.setLighting(cfg.lighting);
          w.force(cfg.weatherType);
          let cx = cfg.car.x, cz = cfg.car.z, cyaw = cfg.car.yaw;
          if (cfg.snapRoute && g.world[cfg.snapRoute]?.samples) {
            const best = g.world[cfg.snapRoute].samples.reduce((a, b) =>
              Math.hypot(b.pos.x - cx, b.pos.z - cz) < Math.hypot(a.pos.x - cx, a.pos.z - cz) ? b : a);
            cx = best.pos.x; cz = best.pos.z;
            const sign = best.tan.x >= 0 ? 1 : -1;
            cyaw = Math.atan2(best.tan.x * sign, best.tan.z * sign);
          }
          const groundY = g.heightAt(new THREE.Vector3(cx, 0, cz));
          const cy = Math.max(cfg.car.y, groundY + 0.05);
          g.player.reset({ x: cx, y: cy, z: cz }, cyaw);
          for (let i = 0; i < 950; i++) {
            w.update(1 / 30, g.player.pos);
            if (w.type === cfg.weatherType && w.debug().mix >= 1) {
              const targetNight = cfg.lighting === 'night' ? 1 : 0;
              if (cfg.lighting === 'dusk' && Math.abs(w.direction.y - 0.19) < 0.005) break;
              if (cfg.lighting !== 'dusk' && Math.abs(w.night - targetNight) < 0.005) break;
            }
          }
          // 等真实追尾相机和曝光稳定
          for (let i = 0; i < 12; i++) await new Promise((r) => requestAnimationFrame(r));
        }, v);

        const stat = await page.evaluate(async ({ cfg, isMob }) => {
          const w = window.weather;
          const gl = renderer.getContext();
          const px = new Uint8Array(4);
          const info = renderer.info;

          function renderOnce(on) {
            volumetrics.setEnabled(on);
            nightDriving.setConesEnabled(on);
            nightDriving.sync();
            volumetrics.update(w, camera, false, !isMob);
            info.autoReset = false;
            info.reset();
            const t0 = performance.now();
            composer.enabled ? composer.render() : renderer.render(scene, camera);
            gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
            const ms = performance.now() - t0;
            const snap = { ms, calls: info.render.calls, tris: info.render.triangles };
            info.autoReset = true;
            return snap;
          }

          // 预热 shader 编译
          renderOnce(false);
          renderOnce(true);

          const off = [], on = [];
          for (let i = 0; i < 6; i++) {
            off.push(renderOnce(false));
            on.push(renderOnce(true));
          }
          const med = (arr, key) => {
            const s = arr.map((x) => x[key]).sort((a, b) => a - b);
            return +((s[2] + s[3]) / 2).toFixed(2);
          };

          // 采样像素差异（确保效果真实可见且底部道路中心标线不过曝/不遮挡）
          function captureSample(enabled) {
            renderOnce(enabled);
            const W = gl.drawingBufferWidth, H = gl.drawingBufferHeight;
            const buf = new Uint8Array(W * H * 4);
            gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, buf);
            return { W, H, buf };
          }
          const imgOff = captureSample(false);
          const imgOn = captureSample(true);
          let totalDiff = 0, topDiff = 0, roadDiff = 0, roadPixels = 0, topPixels = 0, maxDiff = 0;
          let roadBrightOff = 0, roadBrightOn = 0;
          const W = imgOff.W, H = imgOff.H;
          for (let y = 0; y < H; y += 2) {
            for (let x = 0; x < W; x += 2) {
              const k = (y * W + x) * 4;
              const dr = Math.abs(imgOn.buf[k] - imgOff.buf[k]);
              const dg = Math.abs(imgOn.buf[k + 1] - imgOff.buf[k + 1]);
              const db = Math.abs(imgOn.buf[k + 2] - imgOff.buf[k + 2]);
              const d = (dr + dg + db) / 3;
              if (d > maxDiff) maxDiff = d;
              totalDiff += d;
              if (y > H * 0.45) { topDiff += d; topPixels++; }
              // 画面下部中央为车前道路标线区（WebGL y=0 在底部）
              if (y > H * 0.08 && y < H * 0.34 && x > W * 0.35 && x < W * 0.65) {
                roadDiff += d;
                roadBrightOff += (imgOff.buf[k] + imgOff.buf[k + 1] + imgOff.buf[k + 2]) / 3;
                roadBrightOn += (imgOn.buf[k] + imgOn.buf[k + 1] + imgOn.buf[k + 2]) / 3;
                roadPixels++;
              }
            }
          }
          const totalPx = Math.ceil(W / 2) * Math.ceil(H / 2);
          return {
            id: cfg.id,
            offMs: med(off, 'ms'),
            onMs: med(on, 'ms'),
            deltaMs: +(med(on, 'ms') - med(off, 'ms')).toFixed(2),
            offCalls: med(off, 'calls'),
            onCalls: med(on, 'calls'),
            deltaCalls: Math.round(med(on, 'calls') - med(off, 'calls')),
            deltaTris: Math.round(med(on, 'tris') - med(off, 'tris')),
            volDebug: volumetrics.debug(),
            nightDebug: nightDriving.debug(),
            meanDiff: +(totalDiff / totalPx).toFixed(2),
            maxDiff: +maxDiff.toFixed(1),
            upperDiff: +(topDiff / Math.max(1, topPixels)).toFixed(2),
            roadDiff: +(roadDiff / Math.max(1, roadPixels)).toFixed(2),
            roadBrightDelta: +((roadBrightOn - roadBrightOff) / Math.max(1, roadPixels)).toFixed(2),
          };
        }, { cfg: v, isMob: layout === 'mobile' });

        // 拍 OFF / ON 真实主循环帧对照图（隐藏 HUD 以便清晰检视画面）
        await page.evaluate(() => { document.querySelectorAll('#hud,#mobileCtrl,#minimap,#toast').forEach((el) => { if (el) el.style.visibility = 'hidden'; }); });
        await page.evaluate(async () => {
          volumetrics.setEnabled(false);
          nightDriving.setConesEnabled(false);
          for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r));
        });
        await page.screenshot({ path: join(outDir, `${layout}-${v.id}-off.png`) });

        await page.evaluate(async () => {
          volumetrics.setEnabled(true);
          nightDriving.setConesEnabled(true);
          for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r));
        });
        await page.screenshot({ path: join(outDir, `${layout}-${v.id}-on.png`) });

        viewStats.push(stat);
      }

      assert.deepEqual(issues, [], `${layout}: browser errors: ${issues.join('; ')}`);
      allResults.push({ layout, wiring, views: viewStats });
    } finally {
      await context.close();
    }
  }
  console.log(JSON.stringify(allResults, null, 2));
} finally {
  await browser?.close();
  server.close();
}
