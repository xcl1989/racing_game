async () => {
  const g = game, w = weather, THREE = await import('three');
  let checks = 0;
  const ok = (c, m) => { if (!c) throw Error(m); checks++; };
  // Drive weather + game + the real per-frame lighting sync (what animate() runs).
  const frame = () => { w.update(1 / 30, g.player.pos); g.update(1 / 30, { throttle: 0, brake: 0, steer: 0, handbrake: false }); nightDriving.sync(); };
  const sun = (() => { let s; g.track.gatesGroup.parent.traverse((o) => { if (o.isDirectionalLight && !s) s = o; }); return s; })();
  const start = w.mode;
  ok(start === 'day' && w.night === 0, 'default is day');
  ok(!w.setLighting('noon'), 'unknown lighting mode rejected');
  g.startMode('free'); g.state = 'running';
  g.player.reset({ x: 1050, y: 0, z: 310 }, 0);
  const exposure = { day: w.exposure, sun: sun.intensity };
  ok(w.setLighting('dusk') && w.mode === 'dusk', 'switch to dusk');
  const bakes0 = w.debug().bakes;
  let y0 = w.direction.y, t = 0;
  for (; t < 900 && Math.abs(w.direction.y - 0.19) > 0.005; t++) w.update(1 / 30, g.player.pos);
  const duskSeconds = t / 30;
  ok(w.night === 0 && w.direction.y < 0.25 && w.direction.y > 0.15, `dusk sun is low: ${w.direction.y.toFixed(3)}`);
  ok(duskSeconds > 10 && duskSeconds < 30, `dusk transition eases over ${duskSeconds.toFixed(1)}s`);
  ok(w.exposure !== exposure.day && sun.intensity < exposure.sun, 'dusk relights the scene');
  for (let i = 0; i < 300; i++) w.update(1 / 30, g.player.pos);
  const settledBakes = w.debug().bakes;
  for (let i = 0; i < 300; i++) w.update(1 / 30, g.player.pos);
  ok(w.debug().bakes === settledBakes, 'no rebake once dusk settles');
  ok(w.setLighting('night') && w.mode === 'night', 'switch to night');
  for (let i = 0; i < 3000 && w.night < 0.995; i++) frame();
  ok(w.night > 0.99, `night reached ${w.night.toFixed(3)}`);
  const desktop = /iPhone|Android|Mobi/i.test(navigator.userAgent) === false;
  const dbg = nightDriving.debug();
  // Both device classes get the ground decal; only desktop high quality adds the two SpotLights (backlog §4.2).
  ok(dbg.beam === true, `ground decal on every device: beam=${dbg.beam}`);
  ok(dbg.spots === (desktop ? 2 : 0), `spotlight count by device class: ${dbg.spots}`);
  ok(sun.intensity < exposure.sun * 0.4 && w.exposure < exposure.day, 'night dims direct light');
  const tail = g.player.nightTail;
  ok(tail > 0.9, 'tail lamps lit at night');
  document.getElementById('btn-pause-headlights').click();
  ok(nightDriving.debug().beam === false && nightDriving.debug().spots === 0, 'headlights toggle off');
  document.getElementById('btn-pause-headlights').click();
  ok(nightDriving.debug().beam === true, 'headlights toggle on');
  // Weather must remain an independent axis: rain at night keeps night and wet roads.
  w.force('rain');
  for (let i = 0; i < 500; i++) w.update(1 / 30, g.player.pos);
  ok(w.type === 'rain' && w.night > 0.99 && w.wet === 1, 'rain and night combine');
  ok(w.debug().bakes - settledBakes < 200, 'transition rebakes are throttled');
  // Cycle: 20 minutes per day, and it passes through dusk and night again.
  ok(w.setLighting('cycle') && w.mode === 'cycle', 'cycle mode');
  let minNight = 1, maxNight = 0, dusk = false, days = 0, last = w.night;
  for (let i = 0; i < 20 * 60 * 30; i++) {
    w.update(1 / 30, g.player.pos);
    minNight = Math.min(minNight, w.night); maxNight = Math.max(maxNight, w.night);
    if (w.night > 0.05 && w.night < 0.95) dusk = true;
    if (w.night >= 0.99 && last < 0.99) days++;
    last = w.night;
  }
  ok(days === 1, `one full day in 20 minutes: ${days}`);
  ok(minNight < 0.01 && maxNight > 0.99 && dusk, 'cycle covers day, dusk and night');
  // Fog is its own weather (backlog §5): much closer than overcast, and stays close at night.
  w.force('fog');
  for (let i = 0; i < 500; i++) frame();
  ok(w.type === 'fog' && w.night > 0.99, 'fog at night');
  const fogNear = g.track.gatesGroup.parent.fog.near, fogFar = g.track.gatesGroup.parent.fog.far;
  ok(fogNear < 40 && fogFar < 260, `fog collapses visibility: near=${fogNear.toFixed(0)} far=${fogFar.toFixed(0)}`);
  ok(w.setLighting('day') && w.mode === 'day', 'restore day');
  for (let i = 0; i < 3000 && w.night > 0; i++) frame();
  for (let i = 0; i < 30; i++) frame();
  ok(w.night === 0 && nightDriving.debug().beam === false && g.player.nightTail === 0, 'day turns lights off');
  g.toMenu();
  return { checks };
}
