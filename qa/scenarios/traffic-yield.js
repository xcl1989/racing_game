async () => {
  const { AICar } = await import('/js/car.js');
  const { trafficTargets, prepareTraffic } = await import('/js/traffic.js');
  const { createCityTrafficRouting } = await import('/js/traffic-routing.js');
  const w = game.world;
  const router = createCityTrafficRouting(w, game.navGraph);
  const dt = 1 / 30;
  let checks = 0;
  const check = (cond, msg) => { if (!cond) throw new Error(`traffic-yield: ${msg}`); checks++; };

  function carsOverlap(a, b) {
    if (Math.abs(a.pos.y - b.pos.y) > 2) return false;
    const dx = b.pos.x - a.pos.x, dz = b.pos.z - a.pos.z;
    if (dx * dx + dz * dz > 26) return false;
    const ax = Math.sin(a.yaw), az = Math.cos(a.yaw), bx = Math.sin(b.yaw), bz = Math.cos(b.yaw);
    const cos = Math.abs(ax * bx + az * bz), sin = Math.abs(ax * bz - az * bx);
    const hL = 2.05, hW = 0.88;
    const projAL = hL + hL * cos + hW * sin, projAW = hW + hL * sin + hW * cos;
    return Math.abs(dx * ax + dz * az) < projAL && Math.abs(dx * az - dz * ax) < projAW &&
      Math.abs(dx * bx + dz * bz) < projAL && Math.abs(dx * bz - dz * bx) < projAW;
  }

  // 1. Route right-of-way metadata checks
  check(w.highway.trafficPriority === 4, 'highway priority 4');
  check(w.national.trafficPriority === 3, 'national priority 3');
  check(w.cityRoute.trafficPriority === 2, 'cityRoute priority 2');
  check(typeof w.northInterchange.traffic.priorityAt === 'function', 'northInterchange dynamic priority');
  const commLen = w.northInterchange.traffic.curve.getCurveLengths();
  const entryMid = (commLen.at(-3) + commLen.at(-2)) * 0.5 / w.northInterchange.traffic.length;
  check(w.northInterchange.traffic.priorityAt(0.005) === 1 &&
    w.northInterchange.traffic.priorityAt(entryMid) === 1 &&
    w.northInterchange.traffic.priorityAt(0.9) === 4,
    'northInterchange ramp=1 mainline=4');

  // 2. Red-light queue holds without running red, then launches cleanly with >= 6.8m spacing
  {
    const base = w.cityRoute;
    if (!base.trafficPace) prepareTraffic(base);
    let stopStation = 60;
    for (let s = 20; s < base.length; s += 2) {
      const p = base.curve.getPointAt(s / base.length);
      const t = base.curve.getTangentAt(s / base.length).setY(0).normalize();
      const px = p.x + t.z * (-2.2), pz = p.z - t.x * (-2.2);
      const hit = w.lights.find((l) => {
        const dx = l.pos.x - px, dz = l.pos.z - pz;
        return dx * t.x + dz * t.z >= 10 && dx * t.x + dz * t.z <= 13 && Math.abs(dx * t.z - dz * t.x) < 4;
      });
      if (hit) { stopStation = s; break; }
    }
    const queue = [];
    for (let k = 0; k < 4; k++) {
      const s = ((stopStation - k * 8.5) % base.length + base.length) % base.length;
      const c = new AICar(0xffffff, -2.2, 13, null, base, 1, s / base.length);
      c.group.visible = true; c.reaction = 0; c.speed = 0;
      queue.push(c);
    }
    // Hold red for 8 seconds: must NOT break red-light queue via deadlock recovery
    const leadStart = queue[0].pos.clone();
    for (let k = 0; k < 240; k++) {
      trafficTargets(queue, w.lights, () => 0, 0.2, dt);
      for (const c of queue) c.updateTraffic(dt, c.route);
    }
    check(queue[0].pos.distanceTo(leadStart) < 4.5 && queue[0].speed < 0.2, 'lead car holds at red light');
    check(queue.every((c) => !(c._recoverTimer > 0)), 'deadlock recovery never fires on red-light queue');

    // Switch to green for 8 seconds: all 4 launch smoothly with zero overlap and clean spacing
    const greenPos = queue.map((c) => c.pos.clone());
    let minSpacing = Infinity, overlaps = 0;
    for (let k = 0; k < 240; k++) {
      trafficTargets(queue, w.lights, () => 2, 0.2, dt);
      for (const c of queue) c.updateTraffic(dt, c.route);
      for (let i = 0; i < queue.length; i++) for (let j = i + 1; j < queue.length; j++) {
        minSpacing = Math.min(minSpacing, queue[i].pos.distanceTo(queue[j].pos));
        if (carsOverlap(queue[i], queue[j])) overlaps++;
      }
    }
    check(overlaps === 0 && minSpacing >= 6.8, `queue launch spacing=${minSpacing.toFixed(2)} overlaps=${overlaps}`);
    check(queue.every((c, i) => c.pos.distanceTo(greenPos[i]) > 25), 'all queued cars launched on green');
    for (const c of queue) c.disposeModel?.();
  }

  // 3. Highway ramp-merge yielding sweep: ramp car merges without colliding into highway mainline
  {
    const hw = w.highway, comm = w.northInterchange.traffic;
    if (!hw.trafficPace) prepareTraffic(hw);
    if (!comm.trafficPace) prepareTraffic(comm);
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
    let mergeOverlaps = 0;
    for (const back of [112, 122, 132, 142]) {
      const mainStart = ((bestHwS - back) % hw.length + hw.length) % hw.length;
      const rampCarStart = Math.max(0, rampStart + (rampEnd - rampStart) * 0.12);
      const mainCar = new AICar(0x4488cc, -7.5, 28, null, hw, 1, mainStart / hw.length);
      const rampCar = new AICar(0xcc8844, 0, 27, null, comm, 1, rampCarStart / comm.length);
      mainCar.group.visible = rampCar.group.visible = true;
      mainCar.reaction = rampCar.reaction = 0;
      mainCar.speed = 28; rampCar.speed = 18;
      for (let k = 0; k < 240; k++) {
        trafficTargets([mainCar, rampCar], w.lights, w.signalAt, 0.25, dt);
        mainCar.updateTraffic(dt, mainCar.route);
        rampCar.updateTraffic(dt, rampCar.route);
        if (carsOverlap(mainCar, rampCar)) mergeOverlaps++;
      }
      mainCar.disposeModel?.();
      rampCar.disposeModel?.();
    }
    check(mergeOverlaps === 0, `highway ramp merge overlaps=${mergeOverlaps}`);
  }

  // 4. High-density multi-seed stress (2 seeds x 90s): zero deadlocks, zero off-road, zero wall hits
  {
    let unresolved = 0, offRoad = 0, wallHits = 0, maxStopSec = 0;
    for (const seed of [777777, 987654]) {
      let s = seed >>> 0;
      const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
      const oldRand = Math.random;
      Math.random = rnd;
      const cars = [];
      try {
        const add = (route, count, [lo, hi], lane, twoWay = false, shift = 0) => {
          if (!route.trafficPace) prepareTraffic(route);
          for (let k = 0; k < count; k++) {
            const dir = twoWay ? (k % 2 === 0 ? 1 : -1) : 1;
            const c = new AICar(0x8899aa, lane, lo + rnd() * (hi - lo), null, route, dir, ((k + rnd() * 0.55) / count + shift) % 1);
            c.group.visible = true; c.reaction = 0; cars.push(c);
          }
        };
        add(w.highway, 8, [25, 33], -2.6, true);
        add(w.highway, 6, [24, 31], -7.5, false, 0.04);
        add(w.northInterchange.traffic, 6, [24, 29], 0, false, 0.02);
        add(w.cityRoute, 14, [11, 15], -2.2, true);
        add(w.swLink, 3, [20, 24], -2.4, false);
        add(w.approachTraffic.lake, 3, [13, 16], -2.2, true);
      } finally {
        Math.random = oldRand;
      }
      cars.forEach((c, i) => router.install(c, (Math.imul(i + 1, 0x9e3779b1) ^ Math.imul(seed, 0x85ebca6b) ^ Math.floor(c.total * 1000)) >>> 0));
      const stop = new Int32Array(cars.length);
      for (let k = 0; k < 2700; k++) {
        w.update(dt);
        trafficTargets(cars, w.lights, w.signalAt, 0.35, dt);
        for (let i = 0; i < cars.length; i++) {
          cars[i].updateTraffic(dt, cars[i].route);
          stop[i] = cars[i].speed < 0.25 && !cars[i].turn ? stop[i] + 1 : 0;
          if (stop[i] * dt > maxStopSec) maxStopSec = stop[i] * dt;
          if (k % 30 === 0) {
            if (!w.surfaceAt(cars[i].pos)) offRoad++;
            if (w.bldColliders.some((b) => Math.abs(cars[i].pos.x - b.x) < b.hw && Math.abs(cars[i].pos.z - b.z) < b.hd)) wallHits++;
          }
        }
      }
      for (let i = 0; i < cars.length; i++) if (stop[i] * dt >= 28) unresolved++;
      for (const c of cars) c.disposeModel?.();
    }
    check(unresolved === 0, `high-density unresolved deadlocks=${unresolved}`);
    check(maxStopSec < 28, `high-density maxStopSec=${maxStopSec.toFixed(1)}s`);
    check(offRoad === 0 && wallHits === 0, `offRoad=${offRoad} wallHits=${wallHits}`);
  }

  return { checks };
}
