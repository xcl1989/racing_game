async () => {
  const { createCityTrafficRouting } = await import('/js/traffic-routing.js');
  const { AICar } = await import('/js/car.js');
  const { trafficTargets } = await import('/js/traffic.js');
  const g = game, w = game.world, router = createCityTrafficRouting(w, g.navGraph);
  const ok = (condition, message) => { if (!condition) throw Error(message); };
  ok(router.alternatives.length === 2, `two audited shortcuts: ${router.alternatives.length}`);
  const outcomes = new Set();
  let checks = 1;
  for (const seed of [0x91debe2c, 0xdeadbeef, 0x12345678, 0x42dbaba, 0x5930ff97, 0x91211345, 0xf0ad7a97, 0x14fc8e23]) {
    const c = new AICar(0xffffff, -2.2, 12, null, router.base, 1, (router.entry - 4) / router.base.length);
    router.install(c, seed);
    c.reaction = 0; c.speed = 12;
    const old = c.pos.clone();
    const step = () => {
      w.update(1 / 30);
      trafficTargets([c], w.lights, w.signalAt, 0.4);
      c.updateTraffic(1 / 30, c.route);
      ok(c.pos.distanceTo(old) <= 0.65 && w.surfaceAt(c.pos), `continuous paved route: ${seed}`);
      old.copy(c.pos);
    };
    for (let i = 0; i < 18; i++) step();
    const route = c.route;
    outcomes.add(route.id ?? 'base');
    if (route !== router.base) {
      for (let i = 0; i < 3900 && c.route === route; i++) step();
      ok(c.route === router.base, `connector exits successfully: ${seed}`);
    }
    c.disposeModel?.();
    checks++;
  }
  ok(outcomes.size === 3, `all three route choices: ${[...outcomes]}`);
  return { checks: checks + 1, outcomes: [...outcomes] };
}
