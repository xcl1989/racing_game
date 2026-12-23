async () => {
  const g = game, w = weather, THREE = await import('three');
  let checks = 0;
  const ok = (c, m) => { if (!c) throw Error(m); checks++; };
  const frame = (n = 1) => { for (let i = 0; i < n; i++) { w.update(1 / 30, g.player.pos); g.update(1 / 30, { throttle: 0, brake: 0, steer: 0, handbrake: false }); nightDriving.sync(); } };
  const scene = g.track.gatesGroup.parent;
  const snowPoints = window.snowSystem.points;
  ok(snowPoints, 'snow particle system is in the scene');
  // The preceding 20-minute light cycle can leave snow melting for 40 s.
  // Start the braking comparison on a settled dry surface, without resetting cover.
  w.force('sunny');
  for (let i = 0; i < 1800 && (w.debug().mix < 1 || w.snow > 0 || w.wet > 0); i++) {
    w.update(1 / 30, g.player.pos);
  }
  ok(snowPoints.visible === false && w.snow === 0, 'no snow at start');
  ok(w.mode === 'day' && w.night === 0, 'starts in day');
  g.startMode('free'); g.state = 'running';
  // A dry straight on the highway sprint route: same speed, same brake input, compare stopping distance.
  const R = g.world.sprintRoutes.highway;
  const s0 = R.samples[Math.floor(R.samples.length * 0.3)];
  const place = () => { g.player.reset({ x: s0.pos.x, y: 0, z: s0.pos.z }, Math.atan2(s0.tan.x, s0.tan.z)); g.player.speed = 30; g.player.throttleSm = 0; };
  const brakeDistance = () => {
    place();
    const start = g.player.pos.clone();
    let t = 0;
    for (; t < 600 && g.player.speed > 0.5; t++) g.update(1 / 60, { throttle: 0, brake: true, steer: 0, handbrake: false });
    return { d: g.player.pos.distanceTo(start), t };
  };
  const cornering = (await import('./js/steering.js')).cornering;
  const dry = brakeDistance();
  const dryYaw = cornering(1, 20, g.player.spec.grip, g.player.gripWet(), 0, false).yawRate;
  ok(w.force('snow'), 'force snow');
  ok(w.snow < 0.05, 'snow cover starts near zero while the sky transitions');
  for (let i = 0; i < 500; i++) frame();
  ok(w.type === 'snow', 'snow settled');
  for (let i = 0; i < 900 && w.snow < 0.999; i++) frame();
  ok(w.snow > 0.99, `snow cover reaches 1: ${w.snow.toFixed(3)}`);
  ok(w.wet < 0.2, `snow keeps only a light water film: wet=${w.wet.toFixed(2)}`);
  ok(snowPoints.visible && snowPoints.material.opacity > 0.5, 'snow particles visible');
  ok(scene.fog.far < 1000, `snow reduces visibility: far=${scene.fog.far.toFixed(0)}`);
  // Visual channel: the per-frame sync in animate() feeds setRoadSnow; call it directly as the loop does.
  const roads = await import('./js/roads.js');
  roads.setRoadSnow(w.snow);
  ok(roads.visualSnow.value === 1 && roads.visualWetness.value < 0.5, 'road snow is independent of the water film');
  // Grip: effective slip is capped so a snow race stays drivable, and both player and AI use it.
  const slip = g.player.gripWet();
  ok(slip > 0.7 && slip < 0.85, `snow effective slip: ${slip.toFixed(2)}`);
  const snowy = brakeDistance();
  ok(snowy.d > dry.d * 1.08, `braking distance grows in snow: ${dry.d.toFixed(1)} -> ${snowy.d.toFixed(1)} m`);
  const snowyYaw = cornering(1, 20, g.player.spec.grip, g.player.gripWet(), 0, false).yawRate;
  ok(snowyYaw < dryYaw * 0.95, `lateral grip drops in snow: ${dryYaw.toFixed(3)} -> ${snowyYaw.toFixed(3)}`);
  const p = g.ais[0].racePace;
  ok(p.limit(100, slip) < p.limit(100, 0) * 0.95, 'AI pace slows in snow through the same channel');
  // Shader: snow cover compiles on every road/terrain material and leaves no THREE error.
  let compiled = 0;
  scene.traverse((o) => { if (o.material?.userData.roadSurface || o.material?.userData.surfaceFinish) compiled++; });
  ok(compiled > 10, `materials with snow channel: ${compiled}`);
  // Snow at night combines like rain, and the wet/snow axes stay independent.
  ok(w.setLighting('night'), 'night');
  for (let i = 0; i < 3000 && w.night < 0.995; i++) frame();
  ok(w.night > 0.99 && w.snow > 0.99 && w.type === 'snow', 'snow at night');
  ok(w.force('sunny'), 'clear up');
  for (let i = 0; i < 2700 && w.snow > 0; i++) frame();
  ok(w.type === 'sunny' && w.snow === 0, `snow melts: type=${w.type} snow=${w.snow.toFixed(3)}`);
  for (let i = 0; i < 120 && snowPoints.visible; i++) w.update(1 / 30, g.player.pos);
  ok(!snowPoints.visible && w.wet === 0, 'particles hide once the cover is gone');
  ok(w.setLighting('day'), 'day');
  for (let i = 0; i < 3000 && w.night > 0; i++) frame();
  roads.setRoadSnow(0);
  g.toMenu();
  return { checks };
}
