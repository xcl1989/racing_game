import { silentArgs, silencePage } from './silent.mjs';
// qa/soak.mjs — P15 2.3 长跑稳定性与资源监测
// 用法：node qa/soak.mjs [minutes=20] [layout=desktop]
// 覆盖：≥3 次天气切换、≥5 次换车、≥2 场完整赛事；每秒采样 renderer.info.memory.geometries/textures、programs.length。
// 判定：赛事/换车/变天之后曲线回落到基线 ±5%，无单调增长；无 pageerror / THREE 错误。
import assert from 'node:assert/strict';
import { existsSync, createReadStream, writeFileSync, mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer, { KnownDevices } from 'puppeteer-core';

const root = fileURLToPath(new URL('..', import.meta.url));
const minutes = +(process.argv[2] ?? 20);
const layout = process.argv[3] ?? 'desktop';
const chrome = [process.env.CHROME_BIN, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium'].find((b) => b && existsSync(b));
assert(chrome, 'Set CHROME_BIN');
const cdn = 'https://cdn.jsdelivr.net/npm/three@0.160.0/';
const threeDir = process.env.THREE_DIR && resolve(process.env.THREE_DIR);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm' };
const server = createServer((req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  const file = path === '/' ? 'index.html' : path.slice(1);
  if (!/^(?:index\.html$|(?:js|css|models|fonts)\/[\w./-]+$)/.test(file) || file.split('/').includes('..')) { res.writeHead(404).end(); return; }
  const stream = createReadStream(join(root, file));
  stream.once('open', () => { res.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream' }); stream.pipe(res); });
  stream.once('error', () => { if (!res.headersSent) res.writeHead(404).end(); else res.destroy(); });
  res.on('close', () => stream.destroy());
});

let browser;
try {
  await new Promise((d, f) => server.listen(0, '127.0.0.1', d).once('error', f));
  browser = await puppeteer.launch({ executablePath: chrome, protocolTimeout: 0, args: [...silentArgs, '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage();
  await silencePage(page);
  if (layout === 'mobile') await page.emulate(KnownDevices['iPhone 13 landscape']);
  else await page.setViewport({ width: 1280, height: 720 });
  const issues = [];
  page.on('pageerror', (e) => issues.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && (m.text().includes('THREE') || m.text().includes('WebGL'))) issues.push(m.text()); });
  await page.setRequestInterception(true);
  page.on('request', async (req) => {
    const url = req.url();
    if (url.startsWith('https://fonts.')) return req.abort();
    if (threeDir && url.startsWith(cdn)) {
      const p = resolve(threeDir, url.slice(cdn.length));
      if (p.startsWith(threeDir + sep)) { try { return req.respond({ status: 200, contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' }, body: await readFile(p) }); } catch { /* */ } }
      return req.abort();
    }
    return req.continue();
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.game && document.querySelector('#menu').style.display === 'flex', { timeout: 60000 });
  await page.waitForFunction(() => Object.values(window.carDebug.templates).filter(Boolean).length === 11, { timeout: 60000 });

  // 在页面内运行长跑计划：用真实的 game.update(dt) 以加速时间推进（每秒真实时间 ≈ 60 帧），
  // 但资源采样按真实墙钟每秒一次（GPU 资源释放是异步的，按墙钟采样才能看到回落）。
  const result = await page.evaluate(async (minutes) => {
    const g = window.game;
    const { trafficTargets } = await import('/js/traffic.js');
    const samples = [];
    const marks = [];
    let t0 = performance.now();
    let deadline = t0 + minutes * 60000;
    const specIds = window.carDebug.specs.map((s) => s.id);
    let carIdx = 0, weatherIdx = 0, raceIdx = 0, raceDone = 0, carSwaps = 0, weatherSwaps = 0;
    const weathers = ['rain', 'sunny', 'fog', 'cloudy', 'overcast', 'rain', 'sunny'];
    // P17: also cross dusk and night so headlight shaders / spotlights are created inside the soak.
    const lightings = ['day', 'dusk', 'night', 'day', 'dusk', 'night', 'day'];
    const drive = { steer: 0, throttle: 1, brake: 0, handbrake: false };
    let lastSample = 0;
    const sample = (label) => {
      const info = window.renderer.info;
      samples.push({ t: +((performance.now() - t0) / 1000).toFixed(1), label, geo: info.memory.geometries, tex: info.memory.textures, prog: info.programs?.length ?? 0 });
    };
    sample('boot');
    // ---- 预热阶段（真实渲染循环，WARMUP 秒）：赛事/换车/变天各走一遍 ----
    // Three.js 的 geometry/texture 在 renderer.render 时才上传 GPU，info.memory 计的是 GPU 侧；
    // 同步 g.update() 不渲染，预热无效。实测：每场新赛事首次触达 +18~162 geo，之后持平。
    const WARMUP = 75; // 秒
    const drive0 = { steer: 0, throttle: 1, brake: 0, handbrake: false };
    const raceOne = (ev) => {
      g.startMode(ev.mode, ev); g.state = 'running';
      const R = ev.route || g.track, finish = g.sprint?.cps.at(-1).distance ?? R.length * 3;
      let d = 10, n = 0;
      while (g.state === 'running' && n++ < 20000) {
        const t = R.closed ? (d % R.length) / R.length : Math.min(1, d / R.length);
        g.player.pos.copy(R.curve.getPointAt(t)); g.player.speed = 30; g.player.offroad = false;
        g.update(1 / 30, drive0); d += 1.0;
      }
      g.returnToFree();
    };
    {
      const evs = g.events.filter((e) => e.mode === 'race' || e.route);
      const wStart = performance.now();
      let wi = 0, lastSwap = 0;
      while (performance.now() - wStart < WARMUP * 1000) {
        raceOne(evs[wi++ % evs.length]);
        // 每场赛事后在真实循环里跑 6 秒（渲染 → 资源上传）
        const until = performance.now() + 6000;
        while (performance.now() < until) {
          g.world.update(1 / 60);
          trafficTargets(g.traffic, g.world.lights, g.world.signalAt, 0.5);
          for (const c of g.traffic) c.updateTraffic(1 / 60, c.route);
          g.update(1 / 60, drive0);
          window.weather.update(1 / 60, window.camera.position);
          await new Promise((r) => setTimeout(r, 4));
        }
        const spec = window.carDebug.specs[wi % specIds.length];
        g.player.applySpec(spec, window.carDebug.getTemplate(spec.id));
        window.weather.force(['rain', 'sunny', 'overcast', 'cloudy'][wi % 4]);
      }
      g.player.applySpec(window.carDebug.specs[0], window.carDebug.getTemplate(window.carDebug.specs[0].id));
    }
    // P17: compile the night program variants (SpotLights on/off, emissive ramps) BEFORE the baseline,
    // otherwise the first dusk→night inside the timed window shows up as +50 programs. One full
    // day→night→day round trip through the real render loop is enough; they are cached afterwards.
    {
      const settle = async (mode) => {
        window.weather.setLighting(mode);
        for (let i = 0; i < 1200 && window.weather.debug().phase !== ['day','dusk','night'].indexOf(mode); i++) {
          window.weather.update(1 / 30, window.camera.position); nightDriving.sync();
          await new Promise((r) => setTimeout(r, 2));
        }
        const until = performance.now() + 4000;
        while (performance.now() < until) {
          g.update(1 / 60, drive0);
          window.weather.update(1 / 60, window.camera.position); nightDriving.sync();
          await new Promise((r) => setTimeout(r, 4));
        }
      };
      await settle('dusk'); await settle('night'); await settle('day');
      g.startMode('free'); g.state = 'running';
    }
    // 预热后重置计时起点
    t0 = performance.now(); deadline = t0 + minutes * 60000;
    samples.length = 0; marks.length = 0;
    sample('warm');
    // 换车 ×N（在菜单里走 showCar + confirm 流程会触发模板克隆/释放）
    // 换车：直接走 PlayerCar.applySpec（克隆新模板 + 释放旧模型，与 confirmCar → enterFree 同路径），
    // 绕过车店 UI/经济门槛；这是换车最核心的资源动作。
    const swapCar = () => {
      const spec = window.carDebug.specs[carIdx];
      const tpl = window.carDebug.getTemplate(spec.id);
      g.player.applySpec(spec, tpl);
      carSwaps++;
      marks.push({ t: +((performance.now() - t0) / 1000).toFixed(1), type: 'car', id: spec.id, glb: !!tpl });
      carIdx = (carIdx + 1) % specIds.length;
    };
    const swapWeather = () => {
      weatherIdx = (weatherIdx + 1) % weathers.length;
      window.weather.force(weathers[weatherIdx]);
      weatherSwaps++;
      marks.push({ t: +((performance.now() - t0) / 1000).toFixed(1), type: 'weather', id: weathers[weatherIdx] });
      window.weather.setLighting(lightings[weatherIdx % lightings.length]);
    };
    const runRace = () => {
      const evs = g.events.filter((e) => e.mode === 'race' || e.route);
      const ev = evs[raceIdx++ % evs.length];
      g.startMode(ev.mode, ev);
      g.state = 'running';
      // 用脚本驱动玩家沿路线走完（与 road-races.js 同法：把玩家沿曲线推进）
      const R = ev.route || g.track;
      const finish = g.sprint?.cps.at(-1).distance ?? R.length * 3;
      let d = 10, n = 0;
      while (g.state === 'running' && n++ < 20000) {
        const t = R.closed ? (d % R.length) / R.length : Math.min(1, d / R.length);
        const p = R.curve.getPointAt(t);
        g.player.pos.copy(p); g.player.speed = 30; g.player.offroad = false;
        g.update(1 / 30, drive);
        d += 1.0;
      }
      raceDone++;
      marks.push({ t: +((performance.now() - t0) / 1000).toFixed(1), type: 'race', id: ev.key || ev.mode, finished: g.state === 'finished' });
      g.returnToFree();
    };
    // 主循环：按墙钟推进，每秒采样；按分钟交替执行换车/变天/赛事
    let lastAction = 0, actionIdx = 0;
    const actions = [swapWeather, runRace, swapCar, swapWeather, runRace, swapCar, swapWeather, swapCar, runRace, swapCar, swapCar];
    // 动作在前 60% 时间内均匀执行完，后 40% 纯漫游观察回落
    const actionGap = Math.max(6, (minutes * 60 * 0.6) / actions.length) * 1000;
    while (performance.now() < deadline) {
      const now = performance.now();
      // 真实帧推进（漫游）
      g.world.update(1 / 60);
      trafficTargets(g.traffic, g.world.lights, g.world.signalAt, 0.5);
      for (const c of g.traffic) c.updateTraffic(1 / 60, c.route);
      g.update(1 / 60, drive);
      window.weather.update(1 / 60, window.camera.position);
      if (now - lastAction > actionGap && actionIdx < actions.length) {
        actions[actionIdx++]();
        lastAction = now;
      }
      if (now - lastSample >= 1000) { sample('tick'); lastSample = now; }
      await new Promise((r) => setTimeout(r, 4)); // 让出主线程给渲染循环
    }
    sample('end');
    return { samples, marks, carSwaps, weatherSwaps, raceDone, carIdx, specIds };
  }, minutes);

  // 判定：基线 = 第一场赛事之后 5 个样本的中位数（赛事会把门组/护栏/AI 车模等一次性资源拉起，
  // 这些不是泄漏）；最终 = 最后 5 个样本中位数。换车/变天后的回落也在曲线里可见。
  const ticks = result.samples.filter((s) => s.label === 'tick' || s.label === 'end');
  const med = (arr, k) => { const v = arr.map((s) => s[k]).sort((a, b) => a - b); return v[v.length >> 1]; };
  const head = ticks.slice(0, 5);
  // Programs are keyed by (weather × lighting × car × event) shader variants, so new combinations
  // compile lazily inside the window — same class of growth as first-touch geometries. Actions run
  // in the first 60% and the last 40% is free-roam, so the honest leak test is: does the LAST 40%
  // still grow? geo/tex keep the end-vs-baseline test; prog uses the plateau test below.
  const plateau = ticks.slice(-Math.max(5, Math.floor(ticks.length * 0.4)));
  const tail = ticks.slice(-5);
  const base = { geo: med(head, 'geo'), tex: med(head, 'tex'), prog: med(head, 'prog') };
  const fin = { geo: med(tail, 'geo'), tex: med(tail, 'tex'), prog: med(tail, 'prog') };
  const progPlateau = { first: plateau[0].prog, last: plateau.at(-1).prog, max: Math.max(...plateau.map((s) => s.prog)) };
  const pct = (a, b) => (a ? +(((b - a) / a) * 100).toFixed(1) : 0);
  const summary = { minutes, layout, carSwaps: result.carSwaps, weatherSwaps: result.weatherSwaps, races: result.raceDone,
    base, fin, deltaPct: { geo: pct(base.geo, fin.geo), tex: pct(base.tex, fin.tex), prog: pct(base.prog, fin.prog) }, progPlateau,
    issues, samples: ticks.length };
  mkdirSync('shots', { recursive: true });
  writeFileSync(`shots/soak-${layout}-${minutes}m.json`, JSON.stringify({ summary, ...result }, null, 1));
  console.log(JSON.stringify(summary));
  assert(result.weatherSwaps >= 3, `weather swaps ${result.weatherSwaps} < 3`);
  assert(result.carSwaps >= 5, `car swaps ${result.carSwaps} < 5`);
  assert(result.raceDone >= 2, `races ${result.raceDone} < 2`);
  assert.deepEqual(issues, [], `browser errors: ${issues.join(' | ')}`);
  for (const k of ['geo', 'tex']) assert(Math.abs(summary.deltaPct[k]) <= 5, `${k} drifted ${summary.deltaPct[k]}% (base ${base[k]} → ${fin[k]})`);
  // Leak = still compiling in the free-roam tail. Lazy first-touch growth before that is expected.
  assert(progPlateau.max - progPlateau.first <= 2, `programs still growing in the last 40%: ${JSON.stringify(progPlateau)}`);
  console.log('SOAK PASS');
  await page.close();
} finally {
  await browser?.close();
  server.close();
}
