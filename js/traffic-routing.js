import * as THREE from 'three';
import { prepareTraffic } from './traffic.js';

// A first rollout on the existing clockwise city loop: explicit east-to-west
// turns at two declared road crossings; all other patrols keep their routes.
export function createCityTrafficRouting(world, graph) {
  const base = world.cityRoute;
  const approach = base.curve.curves[4], exit = base.curve.curves[0];
  const before = base.curve.getCurveLengths()[3];
  const station = (line, z) => line.getLength() * (z - line.v1.z) / (line.v2.z - line.v1.z);
  const entryZ = 188, entry = before + station(approach, entryZ);
  const point = (x, z) => new THREE.Vector3(x, approach.v1.y, z);
  const V = new THREE.Vector3();
  const declared = (a, b, x, z) => graph.junctions.some(([u, v, jx, jz]) =>
    (a === u && b === v || b === u && a === v) && x === jx && z === jz);
  const alternatives = [];
  for (const [road, z] of [['city6', 220], ['city7', 350]]) {
    if (!declared('city3', road, 1170, z) || !declared('city1', road, 930, z)) continue;
    const curve = new THREE.CurvePath();
    curve.add(new THREE.LineCurve3(point(1170, entryZ), point(1170, z - 8)));
    curve.add(new THREE.QuadraticBezierCurve3(point(1170, z - 8), point(1170, z), point(1162, z)));
    curve.add(new THREE.LineCurve3(point(1162, z), point(938, z)));
    curve.add(new THREE.QuadraticBezierCurve3(point(938, z), point(930, z), point(930, z - 8)));
    curve.add(new THREE.LineCurve3(point(930, z - 8), point(930, z - 24)));
    curve.getPointAt = (t) => curve.getPoint(t);
    curve.getTangentAt = (t) => curve.getTangent(t);
    const route = { id: `city-via-${road}`, curve, length: curve.getLength(), width: 12, trafficConnector: true, trafficPriority: 1 };
    let safe = true;
    const n = Math.ceil(route.length);
    for (let i = 0; i <= n && safe; i++) {
      const p = curve.getPointAt(i / n), t = curve.getTangentAt(i / n);
      for (const lateral of [-3.4, -2.2, -1]) {
        V.set(p.x + t.z * lateral, p.y, p.z - t.x * lateral);
        if (!world.surfaceAt(V) || world.bldColliders.some((b) => Math.abs(V.x - b.x) < b.hw && Math.abs(V.z - b.z) < b.hd)) safe = false;
      }
    }
    if (safe) {
      prepareTraffic(route);
      alternatives.push({ route, exit: station(exit, z - 24), weight: 2 });
    }
  }
  const mod = (d) => (d % base.length + base.length) % base.length;
  return {
    base, entry, alternatives,
    install(car, seed) {
      if (car.route !== base || car.dir !== 1 || !alternatives.length) return;
      let state = (seed >>> 0) || 1;
      let active = null;
      car.routeAdvance = (step) => {
        if (active) {
          car.total += step;
          if (car.total >= active.route.length) {
            car.total = active.exit + car.total - active.route.length;
            car.route = base;
            active = null;
          }
          return;
        }
        const distance = mod(entry - car.total);
        car.total += step;
        if (step <= 0 || distance > step) return;
        state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
        const weights = 5 + alternatives.reduce((sum, a) => sum + a.weight, 0);
        let value = (state >>> 0) / 4294967296 * weights - 5;
        active = value >= 0 ? alternatives.find((a) => (value -= a.weight) < 0) ?? null : null;
        if (active) { car.route = active.route; car.total = Math.max(0, step - distance); }
      };
    },
  };
}
