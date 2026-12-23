// qa/traffic-yield.mjs — P43 高密度车流与让行前后对照验收
// 固定多组随机种子，在相同路网、相同初始车流与信号相位下对比改前（HEAD）与当前工作区：
// 记录最长停车时间、车车碰撞次数/帧数、未解除死锁数、匝道并线冲突与队列起步表现。
import { silentArgs, silencePage } from './silent.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createReadStream, existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const root = fileURLToPath(new URL('..', import.meta.url));
const outDir = join(root, 'shots', 'p43-traffic');
const chrome = [process.env.CHROME_BIN,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium',
].find((bin) => bin && existsSync(bin));
assert(chrome, 'Set CHROME_BIN to an installed Chrome or Chromium executable.');

const baseRef = process.env.P43_BASE_REF ?? 'HEAD';
const threeDir = process.env.THREE_DIR && resolve(process.env.THREE_DIR);
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
};

const baseFiles = new Map();
for (const name of ['traffic.js', 'car.js', 'traffic-routing.js']) {
  baseFiles.set(`/js/${name}`, execFileSync('git', ['show', `${baseRef}:js/${name}`], { cwd: root }));
}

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

const SEEDS = [123456, 202612, 314159, 777777, 987654];

await mkdir(outDir, { recursive: true });
let browser;
try {
  await new Promise((done, fail) => server.listen(0, '127.0.0.1', done).once('error', fail));
  const target = `http://127.0.0.1:${server.address().port}/`;
  browser = await puppeteer.launch({
    executablePath: chrome,
    args: [...silentArgs, '--enable-unsafe-swiftshader'],
  });

  async function evaluateVersion(version) {
    const context = await browser.createBrowserContext();
    try {
      const page = await context.newPage();
      await silencePage(page);
      await page.setViewport({ width: 900, height: 560 });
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
        if (version === 'before') {
          const override = baseFiles.get(new URL(url).pathname);
          if (override) return req.respond({ status: 200, contentType: 'text/javascript; charset=utf-8', body: override });
        }
        return req.continue();
      });
      await page.evaluateOnNewDocument(() => {
        let seed = 123456;
        Math.random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
      });

      await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForFunction(() => window.game && document.querySelector('#menu').style.display === 'flex', { timeout: 60000 });

      const result = await page.evaluate(async (seeds) => {
        const { AICar } = await import('/js/car.js');
        const { trafficTargets, prepareTraffic } = await import('/js/traffic.js');
        const { createCityTrafficRouting } = await import('/js/traffic-routing.js');
        const g = window.game;
        const w = g.world;
        const router = createCityTrafficRouting(w, g.navGraph);
        const dt = 1 / 30;

        // Deterministic PRNG per seed
        function makeRng(seed) {
          let s = seed >>> 0;
          return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
        }

        // Oriented 2D box overlap check (length 4.2m, width 1.75m conservative inner hull)
        function carsOverlap(a, b) {
          if (Math.abs(a.pos.y - b.pos.y) > 2) return false;
          const dx = b.pos.x - a.pos.x, dz = b.pos.z - a.pos.z;
          const d2 = dx * dx + dz * dz;
          if (d2 > 26) return false;
          const ax = Math.sin(a.yaw), az = Math.cos(a.yaw);
          const bx = Math.sin(b.yaw), bz = Math.cos(b.yaw);
          const aLong = Math.abs(dx * ax + dz * az);
          const aLat = Math.abs(dx * az - dz * ax);
          const bLong = Math.abs(dx * bx + dz * bz);
          const bLat = Math.abs(dx * bz - dz * bx);
          // Separating axis test on each vehicle's local axes with 4.1m x 1.75m body hull
          const cos = Math.abs(ax * bx + az * bz);
          const sin = Math.abs(ax * bz - az * bx);
          const hL = 2.05, hW = 0.88;
          const projAL = hL + hL * cos + hW * sin;
          const projAW = hW + hL * sin + hW * cos;
          if (aLong >= projAL || aLat >= projAW) return false;
          if (bLong >= projAL || bLat >= projAW) return false;
          return true;
        }

        function spawnFleet(seed, highDensity) {
          const rnd = makeRng(seed);
          const oldRandom = Math.random;
          Math.random = rnd;
          const cars = [];
          try {
            const add = (route, count, [lo, hi], lane, twoWay = false, offsetShift = 0) => {
              if (!route.trafficPace) prepareTraffic(route);
              for (let k = 0; k < count; k++) {
                const dir = twoWay ? (k % 2 === 0 ? 1 : -1) : 1;
                const startT = ((k + rnd() * 0.55) / count + offsetShift) % 1;
                const car = new AICar(0x8899aa, lane, lo + rnd() * (hi - lo), null, route, dir, startT);
                car.group.visible = true;
                car.reaction = 0;
                cars.push(car);
              }
            };
            if (!highDensity) {
              // Exact desktop standard fleet mix (32 world traffic cars)
              add(w.highway, 7, [26, 33], -2.6, true);
              add(w.cityRoute, 5, [11, 15], -2.2, true);
              add(w.country, 3, [12, 16], -2, false);
              add(w.national, 4, [18, 22], -2.6, true);
              add(w.approachTraffic.lake, 2, [13, 16], -2.2, true);
              add(w.mountainRoad, 2, [9, 12], -2.2, false);
              add(w.westLake, 2, [13, 16], -2, false);
              add(w.northInterchange.traffic, 1, [26, 29], 0, false);
              add(w.approachTraffic.east, 1, [17, 20], -2.7, false);
              add(w.approachTraffic.belt, 1, [17, 20], -2.7, false);
              add(w.summitRing, 1, [8, 10], -2, false);
              add(w.roundabout, 1, [7, 9], -2, false);
              add(w.trail, 1, [7, 10], 0, false);
              add(w.swLink, 1, [20, 24], -2.4, false);
            } else {
              // High-density stress fleet: dense city intersections + highway/ramp merge + signal queues
              add(w.highway, 10, [25, 33], -2.6, true);
              add(w.highway, 8, [24, 31], -7.5, false, 0.04); // Inner carriageway sharing lane with north-interchange merges
              add(w.northInterchange.traffic, 8, [24, 29], 0, false, 0.02); // Heavy ramp merging + city crossing
              add(w.cityRoute, 16, [11, 15], -2.2, true); // Dense city loops + shortcuts
              add(w.national, 6, [18, 22], -2.6, true);
              add(w.approachTraffic.lake, 4, [13, 16], -2.2, true);
              add(w.approachTraffic.east, 3, [17, 20], -2.7, false);
              add(w.approachTraffic.belt, 3, [17, 20], -2.7, false);
              add(w.swLink, 3, [20, 24], -2.4, false);
              add(w.country, 3, [12, 16], -2, false);
            }
          } finally {
            Math.random = oldRandom;
          }
          cars.forEach((car, i) => router.install(car,
            (Math.imul(i + 1, 0x9e3779b1) ^ Math.imul(seed, 0x85ebca6b) ^ Math.floor(car.total * 1000)) >>> 0));
          return cars;
        }

        function simulate(seed, highDensity, seconds) {
          const cars = spawnFleet(seed, highDensity);
          const steps = Math.round(seconds / dt);
          const settleSteps = Math.round(4 / dt); // ignore initial random-spawn overlap in first 4 s
          const stopTicks = new Int32Array(cars.length);
          const maxStopTicks = new Int32Array(cars.length);
          const activePairs = new Set();
          let collisionEpisodes = 0;
          let collisionTicks = 0;
          let rampCollisionEpisodes = 0;
          let cityCollisionEpisodes = 0;
          let offRoad = 0;
          let wallHits = 0;
          let maxJump = 0;
          let everDeadlocked = 0;
          const deadlockedSeen = new Uint8Array(cars.length);

          for (let k = 0; k < steps; k++) {
            w.update(dt);
            trafficTargets(cars, w.lights, w.signalAt, 0.35, dt);
            for (let i = 0; i < cars.length; i++) {
              const c = cars[i];
              const ox = c.pos.x, oz = c.pos.z;
              c.updateTraffic(dt, c.route);
              const jump = Math.hypot(c.pos.x - ox, c.pos.z - oz);
              if (jump > maxJump) maxJump = jump;
              if (c.speed < 0.25 && !c.turn) {
                stopTicks[i]++;
                if (stopTicks[i] > maxStopTicks[i]) maxStopTicks[i] = stopTicks[i];
                if (k >= settleSteps && stopTicks[i] >= Math.round(32 / dt) && !deadlockedSeen[i]) {
                  deadlockedSeen[i] = 1;
                  everDeadlocked++;
                }
              } else {
                stopTicks[i] = 0;
              }
              if (k % 30 === 0) {
                if (!w.surfaceAt(c.pos)) offRoad++;
                if (w.bldColliders.some((b) => Math.abs(c.pos.x - b.x) < b.hw && Math.abs(c.pos.z - b.z) < b.hd)) wallHits++;
              }
            }
            if (k < settleSteps) continue;
            for (let i = 0; i < cars.length; i++) {
              for (let j = i + 1; j < cars.length; j++) {
                const key = i * 1000 + j;
                const hit = carsOverlap(cars[i], cars[j]);
                if (hit) {
                  collisionTicks++;
                  if (!activePairs.has(key)) {
                    activePairs.add(key);
                    collisionEpisodes++;
                    const mx = (cars[i].pos.x + cars[j].pos.x) * 0.5;
                    const mz = (cars[i].pos.z + cars[j].pos.z) * 0.5;
                    if (mz > 620 && mx > 900 && mx < 1650) rampCollisionEpisodes++;
                    else if (mx >= 790 && mx <= 1310 && mz >= 70 && mz <= 630) cityCollisionEpisodes++;
                  }
                } else {
                  activePairs.delete(key);
                }
              }
            }
          }

          let unresolvedDeadlocks = 0;
          let maxStopSec = 0;
          for (let i = 0; i < cars.length; i++) {
            const sec = maxStopTicks[i] * dt;
            if (sec > maxStopSec) maxStopSec = sec;
            if (stopTicks[i] * dt >= 32) unresolvedDeadlocks++;
          }
          for (const c of cars) c.disposeModel?.();
          return {
            seed,
            cars: cars.length,
            maxStopSec: Number(maxStopSec.toFixed(1)),
            collisionEpisodes,
            collisionTicks,
            cityCollisionEpisodes,
            rampCollisionEpisodes,
            everDeadlocked,
            unresolvedDeadlocks,
            offRoad,
            wallHits,
            maxJump: Number(maxJump.toFixed(2)),
          };
        }

        // Focused queue-launch check: 5 cars queued closely behind a red signal on cityRoute
        function queueLaunchTest() {
          const base = w.cityRoute;
          if (!base.trafficPace) prepareTraffic(base);
          const cars = [];
          // Place 5 cars queued behind signal [1050, 480] or [930, 350] along cityRoute
          // Find a station 14m before a signal along cityRoute
          let stopStation = 60;
          for (let s = 20; s < base.length; s += 2) {
            const p = base.curve.getPointAt(s / base.length);
            const t = base.curve.getTangentAt(s / base.length).setY(0).normalize();
            const px = p.x + t.z * (-2.2), pz = p.z - t.x * (-2.2);
            const hit = w.lights.find((l) => {
              const dx = l.pos.x - px, dz = l.pos.z - pz;
              const front = dx * t.x + dz * t.z;
              const lat = dx * t.z - dz * t.x;
              return front >= 10 && front <= 13 && Math.abs(lat) < 4;
            });
            if (hit) { stopStation = s; break; }
          }
          for (let k = 0; k < 5; k++) {
            const s = ((stopStation - k * 8.5) % base.length + base.length) % base.length;
            const c = new AICar(0xffffff, -2.2, 13, null, base, 1, s / base.length);
            c.group.visible = true;
            c.reaction = 0;
            c.speed = 0;
            cars.push(c);
          }
          // Force all lights red for 3s to settle queue, then all green for 12s
          let phaseVal = 0;
          const fakeSignal = () => phaseVal;
          let minSpacing = Infinity;
          let overlaps = 0;
          const movedAt = new Array(cars.length).fill(null);
          let greenPos = cars.map((c) => c.pos.clone());
          for (let k = 0; k < 450; k++) {
            phaseVal = k < 90 ? 0 : 2;
            if (k === 90) greenPos = cars.map((c) => c.pos.clone());
            trafficTargets(cars, w.lights, fakeSignal, 0.2, dt);
            for (let i = 0; i < cars.length; i++) {
              cars[i].updateTraffic(dt, cars[i].route);
              if (k >= 90 && movedAt[i] === null && cars[i].pos.distanceTo(greenPos[i]) > 1.2) {
                movedAt[i] = Number(((k - 90) * dt).toFixed(2));
              }
            }
            if (k >= 90) {
              for (let i = 0; i < cars.length; i++) {
                for (let j = i + 1; j < cars.length; j++) {
                  const d = cars[i].pos.distanceTo(cars[j].pos);
                  if (d < minSpacing) minSpacing = d;
                  if (carsOverlap(cars[i], cars[j])) overlaps++;
                }
              }
            }
          }
          const displacements = cars.map((c, i) => Number(c.pos.distanceTo(greenPos[i]).toFixed(1)));
          for (const c of cars) c.disposeModel?.();
          return {
            minSpacing: Number(minSpacing.toFixed(2)),
            overlaps,
            movedAt,
            displacements,
            allLaunched: movedAt.every((t) => t !== null) && displacements.every((d) => d > 25),
          };
        }

        // Focused highway ramp-merge check: ramp car & highway mainline car arrive together at north-interchange entry merge
        function rampMergeTest() {
          const hw = w.highway, comm = w.northInterchange.traffic;
          if (!hw.trafficPace) prepareTraffic(hw);
          if (!comm.trafficPace) prepareTraffic(comm);
          // Find exact point where commute ramp finishes merging onto highway (entryEnd)
          const lengths = comm.curve.getCurveLengths();
          const rampStart = lengths.at(-3), rampEnd = lengths.at(-2);
          const mergePt = comm.curve.getPointAt(rampEnd / comm.length);
          let bestHwS = 0, bestD2 = Infinity;
          for (let s = 0; s < hw.length; s += 2) {
            const p = hw.curve.getPointAt(s / hw.length);
            const t = hw.curve.getTangentAt(s / hw.length).setY(0).normalize();
            const px = p.x + t.z * (-7.5), pz = p.z - t.x * (-7.5);
            const d2 = (px - mergePt.x) ** 2 + (pz - mergePt.z) ** 2;
            if (d2 < bestD2) { bestD2 = d2; bestHwS = s; }
          }
          // Sweep arrival offsets so at least one directly conflicts at the acceleration-lane taper
          let totalOverlaps = 0, minDist = Infinity, minMainSpeed = 99, minRampSpeed = 99;
          for (const back of [86, 94, 102, 110, 118, 126, 134, 142, 150]) {
            const mainStart = ((bestHwS - back) % hw.length + hw.length) % hw.length;
            const rampCarStart = Math.max(0, rampStart + (rampEnd - rampStart) * 0.12);
            const mainline = new AICar(0x4488cc, -7.5, 28, null, hw, 1, mainStart / hw.length);
            const merger = new AICar(0xcc8844, 0, 27, null, comm, 1, rampCarStart / comm.length);
            mainline.group.visible = merger.group.visible = true;
            mainline.reaction = merger.reaction = 0;
            mainline.speed = 28;
            merger.speed = 18;
            const pair = [mainline, merger];
            for (let k = 0; k < 240; k++) {
              trafficTargets(pair, w.lights, w.signalAt, 0.25, dt);
              for (const c of pair) c.updateTraffic(dt, c.route);
              const d = mainline.pos.distanceTo(merger.pos);
              if (d < minDist) minDist = d;
              if (carsOverlap(mainline, merger)) totalOverlaps++;
              if (mainline.speed < minMainSpeed) minMainSpeed = mainline.speed;
              if (merger.speed < minRampSpeed) minRampSpeed = merger.speed;
            }
            for (const c of pair) c.disposeModel?.();
          }
          return {
            minDist: Number(minDist.toFixed(2)),
            overlaps: totalOverlaps,
            minMainSpeed: Number(minMainSpeed.toFixed(1)),
            minRampSpeed: Number(minRampSpeed.toFixed(1)),
          };
        }

        const standard = seeds.map((seed) => simulate(seed, false, 180));
        const highDensity = seeds.map((seed) => simulate(seed, true, 180));
        const queueLaunch = queueLaunchTest();
        const rampMerge = rampMergeTest();

        const agg = (rows) => ({
          seeds: rows.length,
          maxStopSec: Math.max(...rows.map((r) => r.maxStopSec)),
          totalCollisions: rows.reduce((s, r) => s + r.collisionEpisodes, 0),
          totalCollisionTicks: rows.reduce((s, r) => s + r.collisionTicks, 0),
          cityCollisions: rows.reduce((s, r) => s + r.cityCollisionEpisodes, 0),
          rampCollisions: rows.reduce((s, r) => s + r.rampCollisionEpisodes, 0),
          everDeadlocked: rows.reduce((s, r) => s + r.everDeadlocked, 0),
          unresolvedDeadlocks: rows.reduce((s, r) => s + r.unresolvedDeadlocks, 0),
          offRoad: rows.reduce((s, r) => s + r.offRoad, 0),
          wallHits: rows.reduce((s, r) => s + r.wallHits, 0),
          maxJump: Math.max(...rows.map((r) => r.maxJump)),
        });

        return {
          standardSummary: agg(standard),
          highDensitySummary: agg(highDensity),
          queueLaunch,
          rampMerge,
          standard,
          highDensity,
        };
      }, SEEDS);

      assert.deepEqual(issues, [], `${version}: browser issues`);
      return result;
    } finally {
      await context.close();
    }
  }

  const mode = process.argv[2] ?? 'compare';
  const report = {};
  if (mode === 'before' || mode === 'compare') report.before = await evaluateVersion('before');
  if (mode === 'after' || mode === 'compare') report.after = await evaluateVersion('after');

  await writeFile(join(outDir, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({
    before: report.before ? {
      standard: report.before.standardSummary,
      highDensity: report.before.highDensitySummary,
      queueLaunch: report.before.queueLaunch,
      rampMerge: report.before.rampMerge,
    } : undefined,
    after: report.after ? {
      standard: report.after.standardSummary,
      highDensity: report.after.highDensitySummary,
      queueLaunch: report.after.queueLaunch,
      rampMerge: report.after.rampMerge,
    } : undefined,
  }, null, 2));

  if (mode === 'compare') {
    const a = report.after;
    assert.equal(a.standardSummary.unresolvedDeadlocks, 0, 'standard fleet unresolved deadlocks');
    assert.equal(a.highDensitySummary.unresolvedDeadlocks, 0, 'high-density unresolved deadlocks');
    assert.equal(a.standardSummary.offRoad, 0, 'standard fleet off-road');
    assert.equal(a.highDensitySummary.offRoad, 0, 'high-density off-road');
    assert.equal(a.standardSummary.wallHits, 0, 'standard fleet wall hits');
    assert.equal(a.highDensitySummary.wallHits, 0, 'high-density wall hits');
    assert(a.standardSummary.maxJump < 2.5 && a.highDensitySummary.maxJump < 2.5, 'traffic jump limit');
    assert(a.queueLaunch.allLaunched && a.queueLaunch.overlaps === 0, 'queue launch smoothness');
    assert(a.highDensitySummary.totalCollisions < report.before.highDensitySummary.totalCollisions,
      `expected fewer high-density collisions (${a.highDensitySummary.totalCollisions} vs ${report.before.highDensitySummary.totalCollisions})`);
    assert(a.highDensitySummary.maxStopSec <= Math.max(30, report.before.highDensitySummary.maxStopSec),
      `expected bounded max stop (${a.highDensitySummary.maxStopSec}s vs ${report.before.highDensitySummary.maxStopSec}s)`);
  }
} finally {
  await browser?.close();
  server.close();
}
