async () => {
  const { input, gyroState, pollInput } = await import('/js/input.js');
  const { SaveManager } = await import('/js/save.js');
  const g = game, r = g.race;
  const $ = id => document.getElementById(id);
  let checks = 0;
  const ok = (value, msg) => { if (!value) throw Error(msg); checks++; };
  const pad = $('steer-pad'), gyro = { ...gyroState };
  const pointer = (el, type, x, id = 1) => el.dispatchEvent(new PointerEvent(type,
    { pointerId: id, button: 0, clientX: x, pointerType: 'touch' }));
  g.startMode('free');
  Object.assign(gyroState, { enabled: false, steer: 0 });
  ok(pad.hidden, 'analog is opt-in');
  pointer($('btn-steer-right'), 'pointerdown', 0);
  ok(input.steer === 1, 'legacy arrows still give full lock');
  pointer($('btn-steer-right'), 'pointerup', 0);
  $('btn-touch-steer').click();
  ok(!pad.hidden && $('btn-pause-touch-steer').getAttribute('aria-pressed') === 'true' &&
    localStorage.getItem('rg_touch_analog') === '1', 'toggle syncs across menus and persists');
  if (!matchMedia('(pointer:fine)').matches) ok(pad.offsetWidth === 114 && !$('btn-steer-left').offsetWidth, 'touch layout swaps controls');
  pointer(pad, 'pointerdown', 60);
  pointer(pad, 'pointermove', 81);
  ok(input.steer > .4 && input.steer < .5, 'small right drag gives partial lock');
  pointer(pad, 'pointermove', 5, 2);
  ok(input.steer > .4, 'second finger does not steal steering');
  pointer(pad, 'pointermove', 0);
  ok(input.steer === -1, 'large drag reaches left lock');
  pointer(pad, 'pointercancel', 0);
  ok(input.steer === 0, 'cancel releases drag');
  Object.assign(gyroState, { enabled: true, steer: .31 });
  pointer(pad, 'pointerdown', 60);
  ok(input.steer === 0, 'active pad overrides tilt even when centered');
  g.togglePause();
  ok(!pad.classList.contains('active') && input.steer === .31, 'pause cancels drag and releases gyro');
  g.togglePause();
  Object.assign(gyroState, gyro);
  $('btn-pause-touch-steer').click();
  pollInput();
  ok(pad.hidden && $('btn-touch-steer').getAttribute('aria-pressed') === 'false', 'back to button steering');

  const p = g.player;
  p.updateFinish(0);
  const coat = p.paint.clearcoatRoughness, reflection = p.paint.envMapIntensity;
  p.updateFinish(1);
  ok(p.paint.clearcoatRoughness < coat && p.paint.envMapIntensity > reflection, 'wet finish tightens highlights');
  p.updateFinish(0);
  ok(p.paint.clearcoatRoughness === coat && p.paint.envMapIntensity === reflection, 'dry finish restores factory values');
  ok(p.group.getObjectByName('wheel-contact')?.material.map.isCanvasTexture, 'wheel contact shares one footprint');
  const road = g.world.roads.find(road => road.id === 'westLake') ?? g.events.find(e => e.key === 'sprint_lakeside').route;
  const lake = road.curve.getPointAt(.4);
  p.pos.set(lake.x, g.heightAt(lake), lake.z);
  Object.assign(p, { speed: 22, surf: 'pave', slip: .16, wet: 0, snow: 0 });
  const drift = { drifting: true, skid: true, dust: false };
  g._wasInWater = false;
  g.spray.update(2);
  let smoke = g.smoke.cursor, spray = g.spray.cursor;
  g.updateWheelFeedback(.05, drift);
  ok(g.smoke.cursor !== smoke && g.spray.cursor === spray, 'dry asphalt emits tire smoke only');
  smoke = g.smoke.cursor;
  p.wet = .95;
  g.updateWheelFeedback(.06, drift);
  g.spray.update(.02);
  ok(g.smoke.cursor === smoke && g.spray.points.visible && g.spray.data.some(v => v.life > 0 && !v.snow), 'rain swaps smoke for spray');
  p.surf = 'dirt';
  g.updateWheelFeedback(.06, drift);
  g.spray.update(.02);
  const film = p.mudFilm;
  ok(film > 0 && g.spray.data.some(v => v.life > 0 && v.mud), 'wet dirt builds mud and ejects clumps');
  p.surf = 'pave';
  g.updateWheelFeedback(.06, drift);
  ok(p.mudFilm < film, 'wet pavement washes mud away');
  p.mudFilm = 0;
  p.wet = .10; p.snow = .9;
  const next = g.spray.cursor;
  g.spray.emit(0, 0, 0, 0, 1, 1, false, 6);
  g.spray.emit(0, 0, 0, 0, 1, 1, false, 48);
  ok(g.spray.data[next].vz > g.spray.data[(next + 1) % g.spray.data.length].vz, 'high speed extends spray');
  const marks = g.skids.cursor;
  g.updateWheelFeedback(.06, drift);
  g.spray.update(.02);
  ok(g.skids.cursor === marks && g.spray.data.some(v => v.life > 0 && v.snow), 'snow uses powder, not black asphalt marks');
  g.spray.update(2);
  ok(!g.spray.points.visible, 'single wheel particle batch hides when idle');
  Object.assign(p, { wet: 0, snow: 0 });

  const mgr = new SaveManager();
  // qa/browser.mjs creates a disposable browser context; preserve earlier fixture slots.
  const slot = 2, slotKey = `rg_save_slot${slot}`;
  const previousSlot = localStorage.getItem(slotKey), previousLast = localStorage.getItem('rg_save_last');
  const oldMgr = g.saveMgr;
  const event = g.events.find(e => e.key === 'sprint_summit');
  const run = (times, checkMid = () => {}) => {
    g.startMode(event.mode, event);
    g.state = 'running';
    r.sprint.cps.forEach((gate, i) => {
      const from = gate.pos.clone().addScaledVector(gate.tan, -1);
      const to = gate.pos.clone().addScaledVector(gate.tan, 1);
      g.elapsed = times[i] + .05;
      r.advance(.1, from, to, 20, 20, false);
      if (i === 1) checkMid();
    });
  };
  const times = [10, 20, 30, 40, 50, 60];
  try {
    mgr.write(slot, { v: 1, name: 'P19 QA', car: 'ferrari', owned: ['ferrari'], _migrated: 1,
      bests: { sprint_summit_p11: 55 }, summitSplits: [2, 1, 3, 4, 5, 6] });
    ok(mgr.read(slot).summitSplits === null, 'invalid split data discarded without resetting legacy records');
    g.attachSave(slot, mgr.read(slot), mgr);
    run(times);
    const baseline = mgr.read(slot);
    ok(g.state === 'finished' && baseline.bests.sprint_summit_p11 === 55 &&
      times.every((n, i) => Math.abs(baseline.summitSplits[i] - n) < 1e-8), 'first split reference saves despite older overall record');
    run([10, 22, 31, 41, 51, 61], () => ok($('split-line').textContent.includes('慢 2.00 秒'), 'gate delta shown mid-run'));
    ok($('res-line').textContent.includes('第 2 段比参考慢 2.00 秒') && Math.abs(mgr.read(slot).summitSplits[5] - 60) < 1e-8, 'slowest sector shown without replacing reference');
    run([9, 19, 29, 39, 49, 59]);
    ok(Math.abs(mgr.read(slot).summitSplits[5] - 59) < 1e-8 && $('res-line').textContent.includes('刷新分段参考'), 'faster full run updates reference');
    g.startMode('free');
    ok($('split-line').hidden && r.splits === null, 'roam clears race-specific HUD');
  } finally {
    mgr.deleteSlot(slot);
    if (previousSlot !== null) localStorage.setItem(slotKey, previousSlot);
    if (previousLast !== null) localStorage.setItem('rg_save_last', previousLast);
    g.slotId = -1;
    g.saveMgr = oldMgr;
    g.toMenu();
  }
  return { checks };
}
