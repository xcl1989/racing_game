import { silentArgs, silencePage } from './silent.mjs';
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
  process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe'),
  process.env.PROGRAMFILES && join(process.env.PROGRAMFILES, 'Google/Chrome/Application/chrome.exe'),
].find((bin) => bin && existsSync(bin));
assert(chrome, 'Set CHROME_BIN to an installed Chrome or Chromium executable.');

const threeDir = process.env.THREE_DIR && resolve(process.env.THREE_DIR);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };
const server = createServer((req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  const file = path === '/' ? 'index.html' : path.slice(1);
  if (!/^(?:index\.html$|(?:js|css|models|fonts|vendor)\/[\w./-]+$)/.test(file) || file.split('/').includes('..')) {
    res.writeHead(404).end();
    return;
  }
  let targetPath = join(root, file);
  if (threeDir && file.startsWith('vendor/three/')) {
    const override = resolve(threeDir, file.slice('vendor/three/'.length));
    if (!override.startsWith(threeDir + sep)) { res.writeHead(404).end(); return; }
    targetPath = override;
  }
  const stream = createReadStream(targetPath);
  stream.once('open', () => {
    res.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream' });
    stream.pipe(res);
  });
  stream.once('error', () => { if (!res.headersSent) res.writeHead(404).end(); else res.destroy(); });
  res.on('close', () => stream.destroy());
});

let browser;
try {
  await new Promise((done, fail) => server.listen(0, '127.0.0.1', done).once('error', fail));
  browser = await puppeteer.launch({
    executablePath: chrome,
    args: [...silentArgs, '--enable-unsafe-swiftshader'],
  });
  const target = `http://127.0.0.1:${server.address().port}/`;
  const requested = process.argv.slice(2);
  const layouts = requested.length ? requested : ['desktop', 'mobile'];
  for (const layout of layouts) {
    assert(['desktop', 'mobile'].includes(layout), `Unknown layout: ${layout}`);
    const context = await browser.createBrowserContext();
    try {
      const page = await context.newPage();
      await silencePage(page);
      if (layout === 'mobile') await page.emulate(KnownDevices['iPhone 13 landscape']);
      else await page.setViewport({ width: 900, height: 560 });
      const issues = [], models = [];
      page.on('pageerror', (err) => issues.push(String(err)));
      page.on('console', (msg) => {
        if (msg.type() === 'error' && msg.text().includes('THREE')) issues.push(msg.text());
      });
      await page.setRequestInterception(true);
      page.on('request', (req) => {
        const url = req.url();
        if (url.endsWith('.glb')) models.push(new URL(url).pathname.split('/').at(-1));
        if (/^https?:\/\//.test(url) && !url.startsWith(target)) {
          issues.push(`external request: ${url}`);
          return req.abort();
        }
        return req.continue();
      });
      await page.evaluateOnNewDocument(() => {
        let seed = 123456;
        Math.random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
        new MutationObserver((records) => {
          for (const record of records) if (record.target.id === 'ld-fill') {
            window.bootProgress.push(parseFloat(record.target.style.width));
          }
        }).observe(document, { subtree: true, attributes: true, attributeFilter: ['style'] });
        window.bootProgress = [];
        // Capture the network window before idle model warm-up, even if the test process reads it late.
        new MutationObserver((records, observer) => {
          if (document.querySelector('#ld-fill')?.style.width === '100%') {
            window.bootModels = performance.getEntriesByType('resource').filter(({ name }) => name.endsWith('.glb')).map(({ name }) => name.split('/').at(-1));
            observer.disconnect();
          }
        }).observe(document, { subtree: true, attributes: true, attributeFilter: ['style'] });
      });
      await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForFunction(() => window.game && document.querySelector('#menu').style.display === 'flex', { timeout: 60000 })
        .catch((error) => { throw new Error(`${layout}: boot failed${issues.length ? `: ${issues.join('; ')}` : ''}`, { cause: error }); });
      const boot = await page.evaluate(() => ({ models: window.bootModels, progress: window.bootProgress }));
      assert.deepEqual(boot.models, ['ferrari.glb'], `${layout}: cold boot loaded unexpected models (${models.join(', ')})`);
      assert(boot.progress.length > 3 && boot.progress.every((n, i, a) => !i || n >= a[i - 1]), `${layout}: progress regressed`);
      await page.waitForFunction(() => Object.values(window.carDebug.templates).filter(Boolean).length === 11, { timeout: 60000 });
      const summary = { layout, boot: boot.models };
      for (const file of ['smoke.js', 'road-races.js', 'road-drive.js', 'ai-models.js', 'landmarks.js', 'tricks.js', 'progression.js', 'traffic-routing.js', 'traffic-yield.js', 'lighting.js', 'snow.js', 'driving-feedback.js', 'chassis-handling.js', 'outdoor.js', 'volumetrics.js', 'city-life.js', 'traffic-lod.js', 'adaptive-quality.js']) {
        const source = (await readFile(new URL(`scenarios/${file}`, import.meta.url), 'utf8')).trim();
        const result = await page.evaluate(`(${source})()`);
        if (file === 'smoke.js') summary.smoke = result.checks;
        if (file === 'road-races.js') {
          assert.equal(result.traffic.cars, layout === 'mobile' ? 21 : 35);
          Object.assign(summary, { roadSamples: result.checked, junctions: result.junctions,
            events: result.events.length, traffic: result.traffic.cars });
        }
        if (file === 'road-drive.js') summary.drives = result.checks.length;
        if (file === 'ai-models.js') summary.aiModels = result.checks;
        if (file === 'landmarks.js') summary.landmarks = result.checks;
        if (file === 'tricks.js') summary.tricks = result.checks;
        if (file === 'progression.js') summary.progression = result.checks;
        if (file === 'traffic-routing.js') summary.trafficRouting = result.checks;
        if (file === 'traffic-yield.js') summary.trafficYield = result.checks;
        if (file === 'traffic-lod.js') summary.trafficLOD = result;
        if (file === 'outdoor.js') summary.outdoor = result;
        if (file === 'volumetrics.js') summary.volumetrics = result.checks;
        if (file === 'city-life.js') summary.cityLife = result;
        if (file === 'lighting.js') summary.lighting = result.checks;
        if (file === 'snow.js') summary.snow = result.checks;
        if (file === 'driving-feedback.js') summary.drivingFeedback = result.checks;
        if (file === 'chassis-handling.js') summary.chassisHandling = result.checks;
        if (file === 'adaptive-quality.js') summary.adaptiveQuality = result.checks;
      }
      assert.deepEqual(issues, [], `${layout}: browser errors`);
      console.log(JSON.stringify(summary));
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  server.close();
}
