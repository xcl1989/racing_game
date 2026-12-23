// Run: node qa/race-navigation-mileage.mjs (optional THREE_DIR, CHROME_BIN)
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const chrome = [process.env.CHROME_BIN, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium'].find(bin => bin && existsSync(bin));
assert(chrome, 'Set CHROME_BIN to an installed Chrome or Chromium executable.');
const threeDir = process.env.THREE_DIR && resolve(process.env.THREE_DIR);
const server = spawn('python3', ['-u', '-m', 'http.server', '0', '--bind', '127.0.0.1'], {
  cwd: fileURLToPath(new URL('..', import.meta.url)), stdio: ['ignore', 'pipe', 'ignore'],
});
let browser;
try {
  const port = await new Promise((done, fail) => {
    server.once('error', fail);
    server.once('exit', code => fail(new Error(`Static server exited: ${code}`)));
    server.stdout.on('data', data => {
      const match = /port (\d+)/.exec(data.toString());
      if (match) done(match[1]);
    });
  });
  browser = await puppeteer.launch({ executablePath: chrome,
    args: ['--autoplay-policy=no-user-gesture-required', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage();
  const issues = [];
  page.on('pageerror', err => issues.push(String(err)));
  const target = `http://127.0.0.1:${port}/`;
  await page.setRequestInterception(true);
  page.on('request', async req => {
    const url = req.url();
    if (/^https?:\/\//.test(url) && !url.startsWith(target)) {
      issues.push(`external request: ${url}`);
      return req.abort();
    }
    const vendorPrefix = `${target}vendor/three/`;
    if (threeDir && url.startsWith(vendorPrefix)) {
      const path = resolve(threeDir, url.slice(vendorPrefix.length));
      if (!path.startsWith(threeDir + sep)) return req.abort();
      try {
        const body = await readFile(path);
        return req.respond({ contentType: 'text/javascript', body });
      } catch (err) { issues.push(String(err)); return req.abort(); }
    }
    return req.continue();
  });
  await page.goto(target, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.game && document.getElementById('menu').style.display === 'flex', { timeout: 60000 });
  const checks = await page.evaluate(async () => {
    const { RACE_REWARDS } = await import('/js/economy.js');
    const dragRecord = 2 * RACE_REWARDS.drag.base;
    const { SaveManager } = await import('/js/save.js');
    const { ACHIEVEMENTS, dailyGoals, localDay } = await import('/js/progression.js');
    const g = window.game, p = g.player, save = new SaveManager();
    const el = id => document.getElementById(id);
    let passed = 0;
    const ok = (value, label) => { if (!value) throw Error(label); passed++; };
    const tick = (dt = 0.1) => g.update(dt, { steer: 0, throttle: 0, brake: 0 });
    const snapshot = () => [g.credits, g.odoTotal, g.odoCarry].join(',');
    const oldUpdate = p.update;
    const oldBuilding = g.carVsBuildings, oldCollision = g.carVsCar;
    let speed = 0, next = null;
    p.update = function () {
      if (next) this.pos.copy(next);
      this.speed = speed;
      this.offroad = false;
      return {};
    };
    g.carVsBuildings = g.carVsCar = () => {};
    try {
      const day = localDay(), distanceGoal = dailyGoals(day)[2].id;
      localStorage.setItem('rg_save_slot0', JSON.stringify({
        v: 1, _migrated: 1, name: 'Legacy mileage', car: 'ferrari', owned: ['ferrari'],
        credits: 123, odoTotal: 21500.5, odoCarry: 500.5,
        pos: { x: 1050, z: 310, yaw: 0 },
        achievements: ACHIEVEMENTS.map(a => a.id), daily: { day, values: {}, claimed: [] },
      }));
      g.attachSave(0, save.read(0), save);
      g.startMode('free');
      p.reset(g._savedPos, 0);
      ok(snapshot() === '123,21500.5,500.5', 'legacy save: no retroactive credit or carry conversion');
      speed = 1.49;
      tick(1);
      ok(snapshot() === '123,21500.5,500.5', 'low-speed threshold');
      speed = 90;
      g.togglePause(); tick(1); g.togglePause();
      ok(snapshot() === '123,21500.5,500.5', 'pause freezes mileage');
      for (let i = 0; i < 16; i++) tick(0.5); // 45 m/frame capped to 30 m
      ok(snapshot() === '123,21980.5,980.5', 'frame cap; no reward before full km');
      speed = -20;
      tick(1);
      ok(snapshot() === '125,22000.5,0.5', 'reverse counts genuine distance; full km pays 2 exactly once');
      ok(el('toast').textContent === '💎 里程积分 +2' && el('credit-val').textContent === '125', 'mileage toast and HUD balance');
      g.save();
      const slot0 = save.read(0);
      ok(slot0.daily.values[distanceGoal] === 500, 'distance goal still advances in meters');
      g.attachSave(1, save.read(save.createSlot('ferrari')), save);
      ok(snapshot() === '0,0,0', 'new slot has independent balance and mileage');
      g.attachSave(0, slot0, save);
      ok(snapshot() === '125,22000.5,0.5', 'save/reload preserves new balance and fractional carry');

      const zoom = g.mmZoomIdx;
      el('btn-minimap').click();
      ok(g.mmZoomIdx === (zoom + 1) % g.mmZooms.length, 'minimap click zoom');
      p.reset(g._savedPos, 0);
      el('btn-open-map').focus();
      g.openBigMap();
      ok(g.state === 'paused' && document.activeElement === el('btn-bigmap-close'), 'map pauses and takes focus');
      [...el('bm-regions').children].find(button => button.textContent === '纳尔山道').click();
      el('btn-nav-go').click();
      const firstRoute = g.nav;
      ok(g.state === 'running' && document.activeElement === el('btn-open-map') && !firstRoute.fallback, 'map selection routes and restores focus/state');
      g.navTick(0.1);
      ok(g.navGuide.group.visible && parseInt(el('nav-val').textContent) > 0, 'navigation distance and guide');
      p.pos.set(10000, 0, 10000);
      g.navTick(1.2);
      ok(g.nav === firstRoute, 'rerouting waits beyond 1.2 s');
      g.navTick(0.01);
      ok(g.nav !== firstRoute && g.nav.fallback && !g.navGuide.routeMesh, 'reroute with disconnected start falls back');
      g.navTick(0.1);
      ok(el('nav-val').textContent.includes('直线'), 'fallback distance copy');
      p.pos.copy(g.nav.dest);
      g.navTick(0.1);
      ok(!g.nav && el('nav-box').style.display === 'none' && el('toast').textContent.includes('已到达'), 'arrival clears route and HUD');

      g.startMode('drag');
      const initialCountdown = g.countdown;
      g.openBigMap(); tick(1); g.closeBigMap();
      ok(g.state === 'countdown' && g.countdown === initialCountdown, 'map restores an unchanged countdown');
      tick(initialCountdown);
      ok(g.state === 'running' && g.elapsed === 0 && snapshot() === '125,22000.5,0.5', 'GO frame does not simulate driving or mileage');
      g.odoCarry = 999;
      const gate = g.dragGate;
      p.pos.copy(gate.pos).addScaledVector(gate.tan, -0.5);
      next = gate.pos.clone().addScaledVector(gate.tan, 0.5);
      p.speed = speed = 20;
      const shake = tick();
      const result = save.read(0);
      ok(g.state === 'finished' && Math.abs(g.elapsed - 0.05) < 1e-9 && shake === g.crashShake, 'finish uses sub-frame gate crossing and preserves short circuit');
      ok(result.credits === 125 + 2 + dragRecord && result.odoCarry === 1 && result.odoTotal === 22002.5, 'finish saves separate 2 mileage + double drag record reward');
      ok(el('res-line').textContent.includes(`+${dragRecord} 积分`) && !el('toast').textContent.includes('里程积分'), 'race result does not mix payout types or show mileage toast');
      ok(result.pos.x === slot0.pos.x && result.pos.z === slot0.pos.z, 'race finish does not overwrite free-roam spawn');
    } finally {
      p.update = oldUpdate;
      g.carVsBuildings = oldBuilding;
      g.carVsCar = oldCollision;
      g.toMenu();
    }
    return passed;
  });
  assert.deepEqual(issues, [], 'Browser errors');
  console.log(`Race, navigation and mileage: ${checks} checks passed`);
} finally {
  try { await browser?.close(); } finally { server.kill(); }
}
