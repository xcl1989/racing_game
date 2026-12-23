import { silentArgs, silencePage } from './silent.mjs';
import assert from 'node:assert/strict';
import { existsSync, createReadStream } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer, { KnownDevices } from 'puppeteer-core';

const root = fileURLToPath(new URL('../', import.meta.url));
const chrome = [process.env.CHROME_BIN, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium'].find((bin) => bin && existsSync(bin));
assert(chrome, 'Set CHROME_BIN to a Chrome executable.');
const threeDir = process.env.THREE_DIR && resolve(process.env.THREE_DIR);
const mimes = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.woff2': 'font/woff2' };
const server = createServer((req, res) => {
  const name = new URL(req.url, 'http://localhost').pathname.slice(1) || 'index.html';
  if (!/^(?:index\.html|(?:js|css|models|fonts|vendor)\/[\w./-]+)$/.test(name) || name.split('/').includes('..')) return res.writeHead(404).end();
  let targetPath = join(root, name);
  if (threeDir && name.startsWith('vendor/three/')) {
    const p = resolve(threeDir, name.slice('vendor/three/'.length));
    if (!p.startsWith(threeDir + sep)) return res.writeHead(404).end();
    targetPath = p;
  }
  const stream = createReadStream(targetPath);
  stream.once('open', () => { res.setHeader('Content-Type', mimes[extname(name)] ?? 'application/octet-stream'); stream.pipe(res); });
  stream.once('error', () => { if (!res.headersSent) res.writeHead(404).end(); else res.destroy(); });
  res.once('close', () => stream.destroy());
});

let browser;
try {
  await new Promise((done, fail) => server.listen(0, '127.0.0.1', done).once('error', fail));
  browser = await puppeteer.launch({ executablePath: chrome, args: ['--enable-unsafe-swiftshader', ...silentArgs] });
  for (const layout of ['desktop', 'mobile']) {
    const page = await browser.newPage();
    await silencePage(page);
    try {
      if (layout === 'mobile') await page.emulate(KnownDevices['iPhone 13 landscape']);
      else await page.setViewport({ width: 960, height: 600 });
      const issues = [];
      page.on('pageerror', (e) => issues.push(e.message));
      page.on('console', (msg) => { if (msg.type() === 'error' && msg.text().includes('THREE')) issues.push(msg.text()); });
      const target = `http://127.0.0.1:${server.address().port}/`;
      await page.setRequestInterception(true);
      page.on('request', (req) => {
        const url = req.url();
        if (/^https?:\/\//.test(url) && !url.startsWith(target)) { issues.push(`external request: ${url}`); return req.abort(); }
        return req.continue();
      });
      await page.goto(target, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => window.game && window.carDebug, { timeout: 60000 });
      await page.evaluate(() => document.querySelector('#btn-start').click());
      // The first car is a GLB; confirmCar() is a no-op until the model settles and the button enables.
      await page.waitForFunction(() => !document.querySelector('#btn-carGo').disabled, { timeout: 60000 });
      await page.evaluate(() => document.querySelector('#btn-carGo').click());
      const shot = async (name) => {
        if (!process.env.COCKPIT_SHOTS) return;
        await page.waitForFunction(() => getComputedStyle(document.getElementById('toast')).display === 'none', { timeout: 5000 });
        await mkdir(process.env.COCKPIT_SHOTS, { recursive: true });
        await page.screenshot({ path: join(process.env.COCKPIT_SHOTS, `${layout}-${name}.png`) });
      };
      const snap = () => page.evaluate(() => {
        const { player } = game;
        const cabin = scene.getObjectByName('player-cockpit');
        const d = camera.position.clone().sub(player.pos);
        const local = d.clone().applyQuaternion(player.group.quaternion.clone().invert());
        const facing = camera.getWorldDirection(d.clone()).dot(d.set(Math.sin(player.yaw), 0, Math.cos(player.yaw)));
        return { cabin: !!cabin, body: player.group.visible, near: camera.near, facing,
          cockpitDraws: window.cockpitDraws ?? 0,
          label: document.querySelector('#btn-camera').getAttribute('aria-label'),
          hud: getComputedStyle(document.querySelector('#hud')).display,
          speed: +document.querySelector('#speed-val').textContent, local: local.toArray(), car: player.spec.id };
      });
      const wait = (fn) => page.waitForFunction(fn, { timeout: 20000 });
      const cycle = async (label) => {
        if (layout === 'desktop') await page.keyboard.press('c');
        else await page.tap('#btn-camera');
        await page.waitForFunction((text) => document.querySelector('#btn-camera').getAttribute('aria-label').includes(text), {}, label);
      };
      // Body visibility changes before the interpolated rear glance settles.
      const waitForRear = () => wait(() => {
        const heading = camera.position.clone().set(Math.sin(game.player.yaw), 0, Math.cos(game.player.yaw));
        return camera.getWorldDirection(camera.position.clone()).dot(heading) < -.7;
      });
      async function rear(on) {
        if (layout === 'desktop') return on ? page.keyboard.down('b') : page.keyboard.up('b');
        return page.evaluate((held) => {
          document.querySelector('#btn-rear-view').dispatchEvent(new PointerEvent(held ? 'pointerdown' : 'pointerup', { pointerId: 3, cancelable: true }));
        }, on);
      }
      await wait(() => game.state === 'running' && camera.position.distanceTo(game.player.pos) < 14 && camera.position.distanceTo(game.player.pos) > 8);
      assert.deepEqual([...(await snap()).local.slice(2)].map(Math.round), [-9], `${layout}: starts in far chase`);
      await cycle('近追尾');
      await wait(() => camera.position.distanceTo(game.player.pos) < 8);
      assert((await snap()).body);
      await cycle('引擎盖');
      await wait(() => !game.player.group.visible);
      const hood = await snap();
      assert(!hood.cabin && hood.near === .5 && Math.abs(hood.local[2] - 2.55) < .03 && hood.facing > .99);
      await rear(true);
      await wait(() => game.player.group.visible);
      await wait(() => camera.getWorldDirection(camera.position.clone()).dot(camera.position.clone().sub(game.player.pos)) < -4);
      await waitForRear();
      assert((await snap()).facing < -.7, `${layout}: existing hood rear glance`);
      await rear(false);
      await wait(() => !game.player.group.visible);
      await cycle('驾驶舱');
      await wait(() => scene.getObjectByName('player-cockpit') && camera.near < .5);
      const ferrari = await snap();
      assert(!ferrari.body && ferrari.local[0] > .2 && ferrari.local[2] < 0 && ferrari.facing > .95 && ferrari.hud !== 'none');
      await page.evaluate(() => {
        const cabin = scene.getObjectByName('player-cockpit');
        window.cockpitResources = [];
        cabin.traverse((obj) => {
          if (!obj.isMesh) return;
          window.cockpitResources.push([obj, obj.geometry, obj.material, obj.material.map]);
          obj.onBeforeRender = () => { window.cockpitDraws = (window.cockpitDraws || 0) + 1; };
        });
        window.cockpitRig = cabin;
      });
      await wait(() => window.cockpitDraws > 0);
      await shot('ferrari');
      await rear(true);
      await wait(() => !scene.getObjectByName('player-cockpit') && game.player.group.visible && camera.near === .5);
      const reverse = await snap();
      assert(reverse.local[2] > 6 && reverse.facing < -.97);
      await rear(false);
      await wait(() => scene.getObjectByName('player-cockpit') === window.cockpitRig);

      await page.waitForFunction(() => Object.values(carDebug.templates).every(Boolean), { timeout: 60000 });
      // Exercise the actual paused garage, including GLB swaps while a cabin is selected.
      // Fund the slot before previewing: the buy button is rendered once per show(), so a later
      // credit change would leave it disabled and the click would be a no-op.
      await page.evaluate(async () => {
        game.togglePause();
        game.credits = 5000;
        document.querySelector('#btn-pause-garage').click();
        await carDebug.show(carDebug.specs.findIndex(({ id }) => id === 'g63'));
      });
      await wait(() => !scene.getObjectByName('player-cockpit') && game.player.group.visible && camera.near === .5);
      await wait(() => !document.querySelector('#btn-carGo').disabled);
      await page.evaluate(() => {
        document.querySelector('#btn-carGo').click();
        document.querySelector('#btn-resume').click();
      });
      await wait(() => game.state === 'running' && game.player.spec.id === 'g63' && scene.getObjectByName('player-cockpit'));
      assert((await snap()).local[1] > ferrari.local[1] + .4);
      await shot('g63');
      const profiles = await page.evaluate(async () => {
        const tick = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        const p = game.player;
        const seen = [];
        for (const spec of carDebug.specs) {
          p.applySpec(spec, carDebug.getTemplate(spec.id));
          await tick();
          const rig = scene.getObjectByName('player-cockpit');
          const eye = camera.position.clone().sub(p.pos).applyQuaternion(p.group.quaternion.clone().invert());
          seen.push({ id: spec.id, pos: eye.toArray(), profile: [...eye.toArray(), ...rig.scale.toArray()].map((n) => n.toFixed(3)).join(','),
            hidden: !p.group.visible, reused: rig === window.cockpitRig && window.cockpitResources.every(([mesh, geo, mat, map]) =>
              rig.getObjectByName(mesh.name) === mesh && mesh.geometry === geo && mesh.material === mat && mesh.material.map === map) });
        }
        return seen;
      });
      assert.equal(new Set(profiles.map(({ profile }) => profile)).size, 11);
      assert(profiles.every(({ hidden, reused, pos }) => hidden && reused && pos[0] > 0 && pos[1] >= .99 && pos[2] < 0));
      await cycle('远追尾');
      await wait(() => !scene.getObjectByName('player-cockpit') && game.player.group.visible && camera.near === .5);
      const far = await snap();
      assert(far.local[2] < -8 && far.hud !== 'none');
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      assert.equal((await snap()).cockpitDraws, far.cockpitDraws, `${layout}: no off-mode render submissions`);
      await rear(true);
      await waitForRear();
      assert((await snap()).facing < -.7, `${layout}: existing chase rear glance`);
      await rear(false);
      assert.deepEqual(issues, [], `${layout}: browser errors`);
      console.log(`${layout}: four camera modes, rear glance, HUD, garage, ${profiles.length} GLBs, and zero off-mode cockpit draws passed`);
    } finally { await page.close(); }
  }
} finally {
  await browser?.close();
  server.close();
}
