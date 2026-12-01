import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import puppeteer, { KnownDevices } from 'puppeteer-core';

const fontPath = '/fonts/neon-rush-display.woff2';
const family = 'Neon Rush Display';
const remoteFont = /fonts\.(?:googleapis|gstatic)\.com/i;
const chrome = [process.env.CHROME_BIN,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium',
].find((bin) => bin && existsSync(bin));
assert(chrome, 'Set CHROME_BIN to an installed Chrome or Chromium executable.');

const assets = new Map(await Promise.all([
  ['/', 'index.html', 'text/html; charset=utf-8'],
  ['/css/style.css', 'css/style.css', 'text/css'],
  [fontPath, fontPath.slice(1), 'font/woff2'],
].map(async ([path, file, type]) => [path, { type, body: await readFile(new URL(`../${file}`, import.meta.url)) }])));
for (const path of ['/', '/css/style.css']) assert.doesNotMatch(assets.get(path).body.toString(), remoteFont);

// Serve the actual markup and CSS, but isolate this check from gameplay, WebGL and CDNs.
const server = createServer((req, res) => {
  const asset = assets.get(req.url);
  if (!asset) return res.writeHead(204).end();
  res.writeHead(200, { 'Content-Type': asset.type }).end(asset.body);
});
let browser;
try {
  await new Promise((done, fail) => server.listen(0, '127.0.0.1', done).once('error', fail));
  const origin = `http://127.0.0.1:${server.address().port}`;
  browser = await puppeteer.launch({ executablePath: chrome });
  for (const layout of ['desktop', 'mobile', 'missing-font']) {
    const missing = layout === 'missing-font';
    const context = await browser.createBrowserContext();
    try {
      const page = await context.newPage();
      if (layout === 'mobile') await page.emulate(KnownDevices['iPhone 13 landscape']);
      const requested = [], responses = [];
      await page.setRequestInterception(true);
      page.on('request', (req) => {
        const url = req.url();
        requested.push(url);
        if ((missing && url === origin + fontPath) || !url.startsWith(`${origin}/`)) return req.abort();
        return req.continue();
      });
      page.on('response', (res) => {
        if (res.url() === origin + fontPath) responses.push([res.status(), res.headers()['content-type']]);
      });
      await page.goto(origin);
      const probes = [
        ['.overlay .ver', 'v2.46', '500'], ['.ld-sub', 'NEON RUSH', '700'],
        ['#speed-val', '0123456789', '900'], ['.speed-row small', 'km/h', '400'],
        ['#time-val', '1:23.4 / --', '700'], ['#carPrice', '1500', '700'],
        ['.overlay .ver', '\u4e2d\u6587', '500'], ['#carPrice', '\u{1f48e}', '700'],
      ];
      const styles = await page.evaluate(async (cases) => {
        const styles = cases.map(([selector, text], i) => {
          const { fontFamily, fontWeight } = getComputedStyle(document.querySelector(selector));
          const node = document.createElement('span');
          node.id = `font-probe-${i}`;
          node.style.cssText = `display:block;font: ${fontWeight} 20px ${fontFamily}`;
          node.textContent = text;
          document.body.prepend(node);
          return [fontFamily, fontWeight];
        });
        document.body.getBoundingClientRect();
        await document.fonts.ready;
        return styles;
      }, probes);
      const cdp = await page.createCDPSession();
      await cdp.send('DOM.enable');
      await cdp.send('CSS.enable');
      const { root: { nodeId: root } } = await cdp.send('DOM.getDocument');
      for (let i = 0; i < probes.length; i++) {
        const [selector, text, weight] = probes[i];
        assert(styles[i][0].startsWith(`"${family}"`), selector);
        assert.equal(styles[i][1], weight, selector);
        const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root, selector: `#font-probe-${i}` });
        const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId });
        const custom = fonts.filter((font) => font.isCustomFont);
        if (missing || i >= 6) {
          assert.equal(custom.length, 0, `${layout}: expected system fallback for ${text}`);
          assert(fonts.some((font) => font.glyphCount > 0), `${layout}: no rendered glyphs for ${text}`);
        } else {
          assert.equal(custom.length, 1, `${layout}: expected local face for ${text}`);
          assert(custom[0].familyName.startsWith(family), `${layout}: unexpected face ${custom[0].familyName}`);
          assert.equal(custom[0].glyphCount, text.length, `${layout}: unexpected glyph fallback for ${text}`);
        }
      }
      assert.deepEqual(requested.filter((url) => remoteFont.test(url)), [], layout);
      assert.equal(requested.filter((url) => url === origin + fontPath).length, 1, layout);
      assert.deepEqual(responses, missing ? [] : [[200, 'font/woff2']], layout);
      console.log(`${layout}: Orbitron subset and fallback OK`);
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  server.close();
}
