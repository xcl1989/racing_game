// qa/chassis-handling.mjs — P44 驾驶手感与底盘动态专项验收
// 覆盖：
// 1. 同车同路（Ferrari 458 与 YU7）干/湿/雪地制动距离、峰值俯仰与城区/高速过弯对照
// 2. 键盘、触屏（按键与拖动微调）和模拟陀螺仪输入转向响应检查
// 3. 追尾与驾驶舱视角在加速/蛇形变道/重刹过程中的逐帧抖动统计与 prefers-reduced-motion 合规核验
import { silentArgs, silencePage } from './silent.mjs';
import assert from 'node:assert/strict';
import { createReadStream, existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer, { KnownDevices } from 'puppeteer-core';

const root = fileURLToPath(new URL('..', import.meta.url));
const outDir = join(root, 'shots', 'p44-handling');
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

await mkdir(outDir, { recursive: true });
let browser;
try {
  await new Promise((done, fail) => server.listen(0, '127.0.0.1', done).once('error', fail));
  const target = `http://127.0.0.1:${server.address().port}/`;
  browser = await puppeteer.launch({
    executablePath: chrome,
    args: [...silentArgs, '--enable-unsafe-swiftshader'],
  });

  async function runCameraAudit(layout, reducedMotion) {
    const context = await browser.createBrowserContext();
    try {
      const page = await context.newPage();
      await silencePage(page);
      if (layout === 'mobile') await page.emulate(KnownDevices['iPhone 13 landscape']);
      else await page.setViewport({ width: 960, height: 540 });
      await page.emulateMediaFeatures([
        { name: 'prefers-reduced-motion', value: reducedMotion ? 'reduce' : 'no-preference' },
      ]);

      const issues = [];
      page.on('pageerror', (e) => issues.push(e.message));
      page.on('console', (m) => { if (m.type() === 'error' && /THREE|WebGL/.test(m.text())) issues.push(m.text()); });
      await page.setRequestInterception(true);
      page.on('request', (req) => {
        const url = req.url();
        if (/^https?:\/\//.test(url) && !url.startsWith(target)) { issues.push(`external: ${url}`); return req.abort(); }
        return req.continue();
      });

      await page.goto(target + '#autotest', { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForFunction(() => window.game?.state === 'running', { timeout: 60000 });

      const sampleMode = async (modeName) => {
        // Place on long straight highway section, drive accel -> slalom -> heavy brake over ~90 real rAF frames
        return page.evaluate(async () => {
          const THREE = await import('three');
          const g = window.game, p = g.player;
          g.traffic.forEach((c) => { c.group.visible = false; c.pos.set(-2500, 0, -2500); });
          const R = g.world.sprintRoutes.highway;
          const s0 = R.samples[Math.floor(R.samples.length * 0.28)];
          p.reset({ x: s0.pos.x, y: g.heightAt(s0.pos), z: s0.pos.z }, Math.atan2(s0.tan.x, s0.tan.z));
          p.speed = 24;
          p.wet = 0; p.snow = 0;
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

          const euler = new THREE.Euler(0, 0, 0, 'YXZ');
          const fovs = [], rolls = [], pitches = [], bodyPitches = [];
          const keys = (up, down, left, right) => {
            const set = (k, on) => window.dispatchEvent(new KeyboardEvent(on ? 'keydown' : 'keyup', { key: k }));
            set('ArrowUp', up); set('ArrowDown', down); set('ArrowLeft', left); set('ArrowRight', right);
          };

          for (let f = 0; f < 84; f++) {
            if (f < 24) keys(true, false, false, false);
            else if (f < 42) keys(true, false, true, false);
            else if (f < 58) keys(true, false, false, true);
            else keys(false, true, false, false);
            await new Promise((r) => requestAnimationFrame(r));
            euler.setFromQuaternion(camera.quaternion, 'YXZ');
            fovs.push(camera.fov);
            rolls.push(euler.z);
            pitches.push(euler.x);
            bodyPitches.push(p.bodyPitch);
          }
          keys(false, false, false, false);

          // Measure high-frequency jitter: sign reversals of frame-to-frame pitch/roll deltas (excluding smooth turns)
          let maxRollStep = 0, maxPitchStep = 0, pitchSignJitter = 0;
          let prevDP = 0;
          for (let i = 1; i < pitches.length; i++) {
            const dr = rolls[i] - rolls[i - 1];
            const dp = pitches[i] - pitches[i - 1];
            maxRollStep = Math.max(maxRollStep, Math.abs(dr));
            maxPitchStep = Math.max(maxPitchStep, Math.abs(dp));
            if (Math.abs(dp) > 0.002 && Math.abs(prevDP) > 0.002 && Math.sign(dp) !== Math.sign(prevDP)) {
              pitchSignJitter++;
            }
            if (Math.abs(dp) > 0.002) prevDP = dp;
          }
          return {
            fovMin: Number(Math.min(...fovs).toFixed(2)),
            fovMax: Number(Math.max(...fovs).toFixed(2)),
            fovSpan: Number((Math.max(...fovs) - Math.min(...fovs)).toFixed(2)),
            maxAbsRoll: Number(Math.max(...rolls.map(Math.abs)).toFixed(4)),
            maxRollStep: Number(maxRollStep.toFixed(4)),
            maxPitchStep: Number(maxPitchStep.toFixed(4)),
            pitchSignJitter,
            peakBodyPitch: Number(Math.max(...bodyPitches).toFixed(4)),
            vignetteOpacity: Number(getComputedStyle(document.getElementById('vignette')).opacity),
          };
        });
      };

      const chase = await sampleMode('chase');
      // Cycle to cockpit (3 presses: far -> near -> hood -> cockpit)
      for (let i = 0; i < 3; i++) {
        await page.keyboard.press('c');
        await new Promise((r) => setTimeout(r, 60));
      }
      await page.waitForFunction(() => Boolean(scene.getObjectByName('player-cockpit')), { timeout: 10000 });
      const cockpit = await sampleMode('cockpit');

      assert.deepEqual(issues, [], `${layout} reduced=${reducedMotion}: issues`);
      if (reducedMotion) {
        assert(chase.maxAbsRoll < 1e-3, `${layout}: chase roll must be 0 in reduced motion (${chase.maxAbsRoll})`);
        assert(cockpit.maxAbsRoll < 1e-3, `${layout}: cockpit roll must be 0 in reduced motion (${cockpit.maxAbsRoll})`);
        assert(chase.fovSpan < 0.25, `${layout}: chase FOV must stay steady in reduced motion (${chase.fovSpan})`);
        assert(cockpit.fovSpan < 0.25, `${layout}: cockpit FOV must stay steady in reduced motion (${cockpit.fovSpan})`);
        assert.equal(chase.vignetteOpacity, 0, `${layout}: vignette must stay 0 in reduced motion`);
      } else {
        assert(chase.maxAbsRoll > 0.003, `${layout}: chase roll feedback active (${chase.maxAbsRoll})`);
        assert(cockpit.maxAbsRoll > 0.002 && cockpit.maxAbsRoll < 0.03, `${layout}: cockpit subtle roll (${cockpit.maxAbsRoll})`);
      }
      assert(chase.maxPitchStep < 0.04 && chase.maxRollStep < 0.025 && chase.pitchSignJitter <= 3,
        `${layout} reduced=${reducedMotion}: chase jitter pitchStep=${chase.maxPitchStep} rollStep=${chase.maxRollStep} jitter=${chase.pitchSignJitter}`);
      assert(cockpit.maxPitchStep < 0.04 && cockpit.maxRollStep < 0.025 && cockpit.pitchSignJitter <= 3,
        `${layout} reduced=${reducedMotion}: cockpit jitter pitchStep=${cockpit.maxPitchStep} rollStep=${cockpit.maxRollStep} jitter=${cockpit.pitchSignJitter}`);

      return { layout, reducedMotion, chase, cockpit };
    } finally {
      await context.close();
    }
  }

  async function runSurfaceAndInputAudit() {
    const context = await browser.createBrowserContext();
    try {
      const page = await context.newPage();
      await silencePage(page);
      await page.emulate(KnownDevices['iPhone 13 landscape']);
      const issues = [];
      page.on('pageerror', (e) => issues.push(e.message));
      await page.goto(target + '#autotest', { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForFunction(() => window.game?.state === 'running', { timeout: 60000 });

      const data = await page.evaluate(async () => {
        const { CAR_SPECS } = await import('/js/cars.js');
        const { input, gyroState, pollInput } = await import('/js/input.js');
        const g = window.game, p = g.player;
        g.traffic.forEach((c) => { c.group.visible = false; c.pos.set(-2500, 0, -2500); });
        const R = g.world.sprintRoutes.highway;
        const s0 = R.samples[Math.floor(R.samples.length * 0.3)];
        const yaw0 = Math.atan2(s0.tan.x, s0.tan.z);

        const surfaces = [
          ['dry', 0, 0],
          ['wet', 1, 0],
          ['snow', 0.1, 1],
        ];
        const comparison = {};
        for (const carId of ['ferrari', 'yu7']) {
          p.spec = CAR_SPECS.find((s) => s.id === carId);
          comparison[carId] = {};
          for (const [label, wet, snow] of surfaces) {
            // Braking from 35 m/s (126 km/h)
            p.reset({ x: s0.pos.x, y: 0, z: s0.pos.z }, yaw0);
            p.wet = wet; p.snow = snow; p.speed = 35; p.throttleSm = 0;
            const start = p.pos.clone();
            let peakPitch = 0, steps = 0;
            for (; steps < 800 && p.speed > 0.5; steps++) {
              g.update(1 / 60, { throttle: 0, brake: 1, steer: 0, handbrake: false });
              peakPitch = Math.max(peakPitch, p.bodyPitch);
            }
            const brakeM = p.pos.distanceTo(start);

            // City 90-deg cornering test from 17.5 m/s (63 km/h) on city main street approaching z=350
            p.reset({ x: 1050, y: 0, z: 332 }, 0);
            p.wet = wet; p.snow = snow; p.speed = 17.5; p.throttleSm = 0.4;
            let peakRoll = 0, peakYaw = 0, offroadTicks = 0;
            for (let i = 0; i < 95; i++) {
              const turn = i >= 12 && i <= 72 ? 1 : 0;
              g.update(1 / 60, { throttle: 0.5, brake: 0, steer: turn, handbrake: false });
              peakRoll = Math.max(peakRoll, Math.abs(p.bodyRoll));
              peakYaw = Math.max(peakYaw, Math.abs(p.yawRate));
              if (p.offroad) offroadTicks++;
            }
            comparison[carId][label] = {
              brakeM: Number(brakeM.toFixed(1)),
              brakeSec: Number((steps / 60).toFixed(2)),
              peakPitch: Number(peakPitch.toFixed(4)),
              peakRoll: Number(peakRoll.toFixed(4)),
              peakYaw: Number(peakYaw.toFixed(3)),
              offroadTicks,
            };
          }
        }

        // Input pathways: keyboard, touch button, analog drag pad, gyro state
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
        const kbSteer = input.steer;
        window.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowRight' }));

        const btnL = document.getElementById('btn-steer-left');
        btnL.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 11, button: 0, clientX: 0, pointerType: 'touch' }));
        const touchBtnSteer = input.steer;
        btnL.dispatchEvent(new PointerEvent('pointerup', { pointerId: 11, button: 0, clientX: 0, pointerType: 'touch' }));

        document.getElementById('btn-touch-steer').click();
        const pad = document.getElementById('steer-pad');
        pad.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 12, button: 0, clientX: 60, pointerType: 'touch' }));
        pad.dispatchEvent(new PointerEvent('pointermove', { pointerId: 12, button: 0, clientX: 84, pointerType: 'touch' }));
        const touchAnalogSteer = Number(input.steer.toFixed(3));
        pad.dispatchEvent(new PointerEvent('pointerup', { pointerId: 12, button: 0, clientX: 84, pointerType: 'touch' }));
        document.getElementById('btn-touch-steer').click();

        const prevGyro = { ...gyroState };
        gyroState.enabled = true;
        gyroState.steer = 0.42;
        pollInput();
        const gyroMerged = input.steer;
        Object.assign(gyroState, prevGyro);
        pollInput();

        return { comparison, inputs: { kbSteer, touchBtnSteer, touchAnalogSteer, gyroMerged } };
      });

      assert.deepEqual(issues, [], `surface/input issues: ${issues.join('; ')}`);
      for (const carId of ['ferrari', 'yu7']) {
        const c = data.comparison[carId];
        assert(c.wet.brakeM > c.dry.brakeM * 1.35 && c.snow.brakeM > c.dry.brakeM * 1.40, `${carId} brake ordering`);
        assert(c.dry.peakYaw > c.wet.peakYaw && c.dry.peakYaw > c.snow.peakYaw, `${carId} cornering grip ordering`);
      }
      assert.equal(data.inputs.kbSteer, 1);
      assert.equal(data.inputs.touchBtnSteer, -1);
      assert(data.inputs.touchAnalogSteer > 0.4 && data.inputs.touchAnalogSteer < 0.7);
      assert.equal(data.inputs.gyroMerged, 0.42);
      return data;
    } finally {
      await context.close();
    }
  }

  const report = {
    surfaceAndInputs: await runSurfaceAndInputAudit(),
    cameras: [
      await runCameraAudit('desktop', false),
      await runCameraAudit('desktop', true),
      await runCameraAudit('mobile', false),
      await runCameraAudit('mobile', true),
    ],
  };

  await writeFile(join(outDir, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser?.close();
  server.close();
}
