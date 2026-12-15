// node qa/p10-promotion.mjs; optional THREE_DIR, CHROME_BIN, P10_BASE_REF, P10_SHOTS.
// Serve non-P10 modules from the pinned Git tree, not concurrent worktree edits.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer, { KnownDevices } from 'puppeteer-core';

const root = fileURLToPath(new URL('..', import.meta.url));
const chrome = [process.env.CHROME_BIN, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium'].find(p => p && existsSync(p));
assert(chrome, 'Set CHROME_BIN to Chrome or Chromium');
const git = (...args) => execFileSync('git', args, { cwd: root });
const ref = git('rev-parse', process.env.P10_BASE_REF ?? 'HEAD').toString().trim();
const cdn = 'https://cdn.jsdelivr.net/npm/three@0.160.0/';
const three = process.env.THREE_DIR;
const modules = new Map();
const server = createServer(async (req, res) => {
  try {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (path === '/') return res.writeHead(200, { 'Content-Type': 'text/html' }).end(`<!doctype html>
<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"><style>body{margin:0}</style>
<script type="importmap">{"imports":{"three":"${three ? '/three/' : cdn}build/three.module.js","three/addons/":"${three ? '/three/' : cdn}examples/jsm/"}}</script>`);
    if (/^\/(?:baseline\/)?models\/surfaces\/[\w-]+\.jpg$/.test(path)) {
      const file = path.replace(/^\/(?:baseline\/)?/, '');
      const body = path.startsWith('/baseline/') ? git('show', `${ref}:${file}`) : await readFile(resolve(root, file));
      return res.writeHead(200, { 'Content-Type': 'image/jpeg' }).end(body);
    }
    if (!/^\/(?:three|baseline\/js|js)\/[a-zA-Z0-9_./-]+\.js$/.test(path)) return res.writeHead(404).end();
    if (!modules.has(path)) {
      const file = path.slice(1).replace(/^baseline\//, '');
      const live = path === '/js/roads.js' || path === '/js/world.js' || path === '/js/p10-storefronts.js';
      const body = file.startsWith('three/') && three ? await readFile(resolve(three, file.slice(6))) :
        live ? await readFile(resolve(root, file)) : git('show', `${ref}:${file}`);
      modules.set(path, body);
    }
    res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(modules.get(path));
  } catch { res.writeHead(404).end(); }
});

let browser;
try {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  browser = await puppeteer.launch({ executablePath: chrome, args: ['--enable-unsafe-swiftshader'] });
  const shots = process.env.P10_SHOTS;
  if (shots) await mkdir(shots, { recursive: true });
  console.log(JSON.stringify({ baseline: ref }));
  for (const low of [true, false]) {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    page.on('console', msg => { if (msg.type() === 'error' || /storefronts skipped/.test(msg.text())) errors.push(msg.text()); });
    if (low) await page.emulate(KnownDevices['iPhone 13 landscape']);
    else await page.setViewport({ width: 900, height: 560 });
    for (const seed of low ? [123456, 20261018, 314159] : [123456]) {
      await page.goto(`http://127.0.0.1:${server.address().port}/`);
      const result = await page.evaluate(async ({ seed, low }) => {
        const check = (ok, message) => { if (!ok) throw new Error(message); };
        const eq = (a, b, message) => check(JSON.stringify(a) === JSON.stringify(b), message);
        const T = await import('three');
        const { buildWorld } = await import('/js/world.js');
        const { buildWorld: baseline } = await import('/baseline/js/world.js');
        const { buildTrack } = await import('/js/track.js');
        const { buildScenery } = await import('/js/scenery.js');
        const { buildNavGraph, findRoute } = await import('/js/nav.js');
        const { buildLandmarks, findLandmarkSpot } = await import('/js/landmarks.js');
        const { createComposer } = await import('/js/fx.js');
        const names = ['north', 'crossroads', 'south'];
        const locations = [[1170, 480, 610], [1050, 285, 415], [1050, 480, 616]];
        const windows = [[[490, 535], [555, 600]], [[295, 340], [360, 405]], [[490, 535], [555, 600]]];
        function build(makeWorld) {
          let rng = seed;
          const random = Math.random;
          Math.random = () => ((rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0) / 2 ** 32);
          try {
            const scene = new T.Scene();
            const track = buildTrack(scene);
            const world = makeWorld(scene);
            const gate = [.08, .12, .16, .2, .24, .3, .04].flatMap(t => [1, -1].map(side =>
              findLandmarkSpot(world, world.southConn, t, side, [9, 12, 15]))).find(Boolean);
            check(gate, 'south gate landmark missing');
            const landmarks = buildLandmarks(scene, world, [{ ...gate, id: 'south_gate' }]).group;
            const props = buildScenery(scene, track, world, !low).storefrontObstacles;
            const before = rng;
            world.addStorefronts(props);
            check(rng === before, 'P10 advanced global RNG');
            const group = scene.getObjectByName('p10-storefronts') ?? scene.getObjectByName('p10-north-storefronts');
            check(group, 'storefront batch missing');
            world.addStorefronts(props);
            check(rng === before && group === scene.getObjectByName(group.name), 'second attach was not idempotent');
            return { scene, world, track, props, landmarks, group, rng };
          } finally { Math.random = random; }
        }
        // The first build in a page has one-time side effects (texture/program caches) that shift the
        // procedural stream; warm both module graphs once so the comparison is build #2 vs build #2.
        build(baseline); build(buildWorld);
        const a = build(baseline), b = build(buildWorld);
        eq(a.rng, b.rng, 'layout RNG diverged');
        eq(a.world.bldColliders, b.world.bldColliders, 'building colliders changed');
        const nav = ({world, track}) => {
          const graph = buildNavGraph(world, track);
          const { px, py, pz, pw, roadOf, adj, rejected, junctions } = graph;
          return { px, py, pz, pw, roadOf, adj, rejected, junctions,
            routes: locations.flatMap(([x, z0, z1]) => [findRoute(graph, x, z0, x, z1), findRoute(graph, x, z1, x, z0)]) };
        };
        eq(nav(a), nav(b), 'navigation graph or representative routes changed');
        const facades = b.group.userData.facades;
        const north = rows => rows.filter(f => !f.segment || f.segment === 'north').map(({segment, ...f}) => f);
        eq(north(a.group.userData.facades), north(facades),
          'north facade placement or geometry changed');
        const panes = b.group.getObjectByName('p10-storefront-glazing');
        const lights = panes.geometry.getAttribute('paneLight');
        check(lights?.count === panes.count && lights.array.every(Number.isFinite), 'invalid pane lighting');
        const overlap = (l, r, margin = 0) => l.max.x + margin >= r.min.x && l.min.x - margin <= r.max.x &&
          l.max.z + margin >= r.min.z && l.min.z - margin <= r.max.z;
        const box = (x, z, w, d) => new T.Box3(new T.Vector3(x - w / 2, 0, z - d / 2), new T.Vector3(x + w / 2, 0, z + d / 2));
        const meshBoxes = (root) => {
          const list = [], m = new T.Matrix4();
          root.traverse(o => {
            if (!o.isMesh) return;
            o.updateWorldMatrix(true, false);
            o.geometry.computeBoundingBox();
            if (!o.isInstancedMesh) list.push(o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld));
            else for (let i = 0; i < o.count; i++) {
              o.getMatrixAt(i, m);
              list.push(o.geometry.boundingBox.clone().applyMatrix4(m.premultiply(o.matrixWorld)));
            }
          });
          return list;
        };
        const nearCity = list => list.filter(p => overlap(p, box(1110, 450, 240, 340)));
        const { world, scene, group } = b;
        const signalRoots = world.group.children.filter(o => o.isGroup && world.lights.some(({pos}) =>
          o.position.x === pos.x + 7.5 && Math.abs(o.position.z - pos.z) === 7.5));
        check(signalRoots.length === 2 * world.lights.length, 'signal meshes not identified');
        const obstacles = nearCity([scene.getObjectByName('city-sidewalks'), scene.getObjectByName('world-wayfinding'),
          b.landmarks, ...signalRoots, ...b.props].flatMap(meshBoxes));
        const roads = world.cityStreets.map(s => box((s.ax + s.bx) / 2, (s.az + s.bz) / 2,
          Math.abs(s.ax - s.bx) || s.width, Math.abs(s.az - s.bz) || s.width));
        roads.push(...nearCity(world.northInterchange.group.children.filter(o => o.renderOrder === 1).flatMap(meshBoxes)));
        // Test a conservative AABB for every paved ribbon quad, including the belt approach.
        for (const r of world.roads.filter(r => !r.id.startsWith('city'))) for (let i = 1; i < r.samples.length; i++) {
          const quad = [r.samples[i - 1], r.samples[i]].flatMap(s => [-1, 1].map(k =>
            s.pos.clone().addScaledVector(s.side, k * s.w / 2)));
          const bounds = new T.Box3().setFromPoints(quad);
          if (nearCity([bounds]).length) roads.push(bounds);
        }
        const parts = group.children.flatMap(mesh => {
          const tris = (mesh.geometry.index?.count ?? mesh.geometry.attributes.position.count) / 3;
          if (mesh.isInstancedMesh) return meshBoxes(mesh).map(bounds => ({ bounds, triangles: tris }));
          const p = mesh.geometry.attributes.position;
          check(p.count % 4 === 0 && tris === p.count / 2, 'lettering must use quads');
          return Array.from({ length: p.count / 4 }, (_, i) => ({ triangles: 2, bounds: new T.Box3().setFromPoints(
            Array.from({ length: 4 }, (_, j) => new T.Vector3().fromBufferAttribute(p, i * 4 + j))) }));
        });
        const totals = names.map((name, n) => {
          const fs = facades.filter(f => f.segment === name);
          const [x, z0, z1] = locations[n];
          const pieces = parts.filter(p => overlap(p.bounds, box(x, (z0 + z1) / 2, 84, z1 - z0)));
          eq(pieces.length, fs.reduce((sum, f) => sum + f.boxes.length, 0), `${name}: missing generated pieces`);
          let triangles = 0;
          for (const { bounds: p, triangles: count } of pieces) {
            triangles += count;
            const f = fs.find(f => f.lo - .001 <= p.min.z && f.hi + .001 >= p.max.z &&
              Math.abs((p.min.x + p.max.x) / 2 - f.wall) < .75);
            check(f, `${name}: piece has no matching facade`);
            check(windows[n].some(([lo, hi]) => lo <= p.min.z && hi >= p.max.z), `${name}: junction window invaded`);
            check(!roads.some(r => overlap(p, r, .5)), `${name}: paved clearance failed`);
            check(!obstacles.some(o => overlap(p, o)), `${name}: prop/sidewalk clearance failed`);
            check(!world.bldColliders.some(o => Math.abs(o.x + f.side * o.hw - f.wall) > .001 &&
              overlap(p, box(o.x, o.z, o.hw * 2, o.hd * 2))), `${name}: neighbor footprint invaded`);
            for (const x of [p.min.x, (p.min.x + p.max.x) / 2, p.max.x]) for (const z of [p.min.z, (p.min.z + p.max.z) / 2, p.max.z])
              check(world.surfaceAt({ x, z }) === null, `${name}: surfaceAt found pavement`);
          }
          check(triangles <= 1920, `${name}: triangle budget exceeded`);
          if (seed === 123456) {
            // The crossroads is dense with sidewalks, signals and the cross street itself, so only the
            // two corner windows qualify there; the north sample keeps the original 4-6 density.
            const min = name === 'north' ? 4 : 2;
            check(fs.length >= min && fs.length <= 6, `${name}: fixed seed needs ${min}-6 facades, found ${fs.length}`);
            // North keeps the opposite-side pairing; the dense junction may fall back to same-side.
            const opposite = name !== 'north' || fs.find(f => f.kind === 'shop')?.side !== fs.find(f => f.kind === 'workshop')?.side;
            check(fs.some(f => f.kind === 'shop') && fs.some(f => f.kind === 'workshop') && opposite &&
              fs.filter(f => f.kind !== 'secondary').length === 2, `${name}: expected a shop and a workshop: ${JSON.stringify(fs.map(f => [f.kind, f.side, +f.wall.toFixed(1), +f.lo.toFixed(1), +f.hi.toFixed(1)]))}`);
          }
          return { name, facades: fs.length, sides: fs.map(f => f.side), pieces: pieces.length, triangles };
        });
        eq(totals.reduce((sum, x) => sum + x.pieces, 0), parts.length, 'piece outside all audit segments');
        check(group.children.length === 3 && group.children.every(o => !o.castShadow), 'P10 must share three non-shadow batches');
        // Drive two fixed lanes in opposite directions at 50 km/h, with 30 Hz position samples.
        let samples = 0;
        for (const [x, z0, z1] of locations) for (const dir of [-1, 1]) {
          const laneX = x + dir * 2.5;
          for (let d = 0; d <= z1 - z0; d += 50 / 3.6 / 30) {
            const z = dir > 0 ? z0 + d : z1 - d;
            const p = { x: laneX, z };
            check(a.world.surfaceAt(p) === 'pave' && world.surfaceAt(p) === 'pave', 'drive left pavement');
            check(!world.bldColliders.some(o => overlap(box(laneX, z, 2.8, 2.8), box(o.x, o.z, o.hw * 2, o.hd * 2))),
              'drive hit collider');
            samples++;
          }
        }
        const views = [];
        if (seed === 123456) {
          const renderer = new T.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
          renderer.setPixelRatio(Math.min(devicePixelRatio, low ? 1.25 : 2));
          renderer.setSize(innerWidth, innerHeight);
          renderer.info.autoReset = false;
          document.body.append(renderer.domElement);
          const camera = new T.PerspectiveCamera(60, innerWidth / innerHeight, .1, 700);
          for (const {scene} of [a, b]) {
            scene.background = new T.Color(0x9ab6ce);
            scene.fog = new T.Fog(0x9ab6ce, 140, 650);
            scene.add(new T.HemisphereLight(0xe0edff, 0x817662, 2));
            const sun = new T.DirectionalLight(0xffedcf, 2); sun.position.set(100, 100, 80); scene.add(sun);
          }
          const composer = createComposer(renderer, scene, camera, true, !low, low ? .10 : .18);
          const measure = (state, full) => {
            renderer.info.reset();
            if (full) {
              composer.renderPass.scene = state.scene;
              if (composer.gtao) composer.gtao.scene = state.scene;
              composer.render();
            } else renderer.render(state.scene, camera);
            const { calls, triangles } = renderer.info.render;
            return { calls, triangles };
          };
          window.p10Shot = (n, dir, base = false) => {
            const [x, z0, z1] = locations[n];
            camera.position.set(x + dir * 2.5, 2.7, dir > 0 ? z0 : z1);
            camera.lookAt(x, 2.2, camera.position.z + 25 * dir);
            if (base !== undefined) return measure(base ? a : b, false);
          };
          for (let i = 0; i < locations.length; i++) for (const dir of [-1, 1]) {
            const main = [window.p10Shot(i, dir, true), window.p10Shot(i, dir)];
            const full = [measure(a, true), measure(b, true)];
            const delta = main[1].calls - main[0].calls;
            check(delta <= (low ? 4 : 6), `render calls over cap: ${names[i]} ${dir}: ${delta}`);
            views.push({ segment: names[i], dir, main, full });
          }
          check(renderer.getContext().getError() === 0, 'WebGL error');
        }
        return { seed, quality: low ? 'low' : 'high', totals, samples, views };
      }, { seed, low });
      assert.deepEqual(errors, []);
      console.log(JSON.stringify(result));
      if (shots && seed === 123456) for (const [i, name] of ['north', 'crossroads', 'south'].entries()) {
        for (const dir of [-1, 1]) for (const base of [true, false]) {
          await page.evaluate((i, dir, base) => window.p10Shot(i, dir, base), i, dir, base);
          await page.screenshot({ path: resolve(shots, `${name}-${dir}-${low ? 'low' : 'high'}-${base ? 'before' : 'after'}.png`) });
        }
      }
    }
    await page.close();
  }
} finally {
  await browser?.close();
  server.close();
}
