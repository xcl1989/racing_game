import { silentArgs, silencePage } from './silent.mjs';
import assert from 'node:assert/strict';
import { existsSync, createReadStream } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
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
const threeDir = process.env.THREE_DIR && resolve(process.env.THREE_DIR);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };

export async function visualSession(folder, run) {
  const outDir = join(root, 'shots', folder);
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
    const issues = [];
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      const url = req.url();
      if (/^https?:\/\//.test(url) && !url.startsWith(target)) {
        issues.push(`external request: ${url}`);
        return req.abort();
      }
      return req.continue();
    });

    page.on('pageerror', (e) => issues.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' && /THREE|WebGL/.test(m.text())) issues.push(m.text()); });
    await page.evaluateOnNewDocument(() => {
      let seed = 123456;
      Math.random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
    });

    page.on('requestfailed', r => issues.push(r.url()));
    await page.goto(target + '#autotest', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.game?.state === 'running', { timeout: 60000 });
    await run({ page, layout, issues, outDir });
  } finally {
    await browser?.close();
    server.close();
    server.closeAllConnections();
  }
}
