// qa/scenarios/tricks.js — P16.2 路边微玩法：测速相机 / 漂移区 / 跳远点 的触发、星级、积分与存档
async () => {
  const { SaveManager } = await import('/js/tricks.js').then(() => import('/js/save.js'));
  const g = game, ok = (c, m) => { if (!c) throw Error(m); };
  const checks = [];
  const ck = (cond, msg) => { ok(cond, msg); checks.push(msg); };
  const p = g.player;
  const input = { steer: 0, throttle: 0, brake: 0, handbrake: false };
  const step = (n, fn) => { for (let i = 0; i < n; i++) { fn?.(i); g.update(1 / 60, input); } };
  // 标记组存在、8 个点位、龙门/光圈批次
  const group = window.scene.getObjectByName('trick-markers');
  ck(!!group, 'trick markers group exists');
  ck(g.trickSpots.length === 8, `8 trick spots (${g.trickSpots.length})`);
  ck(g.trickSpots.filter((s) => s.kind === 'speedcam').length === 4, '4 speed cams');
  ck(g.trickSpots.filter((s) => s.kind === 'drift').length === 3, '3 drift zones');
  ck(g.trickSpots.filter((s) => s.kind === 'jump').length === 1, '1 jump');
  let draws = 0; group.traverse((m) => { if (m.isMesh) draws++; });
  ck(draws <= 6, `trick markers draw calls ${draws} <= 6`);
  // 旧档：无 tricks 字段
  localStorage.setItem('rg_save_slot0', JSON.stringify({ v: 1, name: 'P16 微玩法', car: 'ferrari', credits: 0, owned: ['ferrari'], bests: {}, raceLog: {} }));
  const save = new SaveManager(); save.lastSlot = 0;
  g.attachSave(0, save.read(0), save);
  ck(Object.keys(g.tricks.speedcam).length === 0 && Object.keys(g.tricks.drift).length === 0, 'legacy slot: tricks empty');
  g.startMode('free'); g.state = 'running';
  const toasts = []; const origToast = g.toast.bind(g); g.toast = (msg, ms) => { toasts.push(msg); origToast(msg, ms); };
  // ---- 测速相机：把玩家放到龙门前方 15m，全油门穿过 ----
  const cam = g.trickSpots.find((s) => s.kind === 'speedcam');
  const start = cam.pos.clone().addScaledVector(cam.tan, -15);
  p.reset({ x: start.x, y: g.heightAt(start), z: start.z }, Math.atan2(cam.tan.x, cam.tan.z));
  p.speed = 50; // m/s = 180 km/h（Ferrari topSpeed 62 → 0.8 → ★★）
  input.throttle = 1;
  let crossed = false;
  for (let i = 0; i < 120 && !crossed; i++) {
    g.update(1 / 60, input);
    // 冻结速度避免物理减速影响断言
    p.speed = 50;
    if (p.pos.distanceTo(cam.pos) < 3) crossed = true;
  }
  ck(crossed, 'player crossed speed cam');
  // 离开 20m 半径后结算
  for (let i = 0; i < 120; i++) { g.update(1 / 60, input); p.speed = 50; if (p.pos.distanceTo(cam.pos) > 24) break; }
  const camToast = toasts.find((t) => t.includes('测速'));
  ck(!!camToast, 'speed cam result toast');
  ck(camToast?.includes('★'), `speed cam has stars: ${camToast}`);
  ck(camToast?.includes('新纪录'), 'speed cam new record');
  const stored = g.tricks.speedcam[cam.id];
  ck(typeof stored === 'number' && stored >= 170 && stored <= 200, `speed cam stored km/h ${stored}`);
  const creditsAfterCam = g.credits;
  ck(creditsAfterCam > 0, `speed cam reward credits ${creditsAfterCam}`);
  // 再穿一次同速：不再给积分（星级未提升）
  toasts.length = 0;
  // A second crossing can also complete a daily challenge. Account for that payout separately.
  const settle = g.onTrickResult, progress = g.updateProgression;
  let repeat, progressionReward = 0;
  g.onTrickResult = r => { if (r.id === cam.id) repeat = r; return settle.call(g, r); };
  g.updateProgression = (...args) => {
    const amount = progress.apply(g, args);
    progressionReward += amount;
    return amount;
  };
  try {
    p.reset({ x: start.x, y: g.heightAt(start), z: start.z }, Math.atan2(cam.tan.x, cam.tan.z)); p.speed = 50;
    for (let i = 0; i < 240; i++) { g.update(1 / 60, input); p.speed = 50; }
  } finally {
    g.onTrickResult = settle;
    g.updateProgression = progress;
  }
  ck(repeat?.stars > 0 && repeat.reward === 0 && g.credits === creditsAfterCam + progressionReward,
    `speed cam: no reward on repeat same stars (delta ${g.credits - creditsAfterCam}, progression ${progressionReward})`);
  // ---- 漂移区：在区内持续设置 slip，积分随时间增长 ----
  const dz = g.trickSpots.find((s) => s.kind === 'drift');
  p.reset({ x: dz.x, y: g.heightAt(dz), z: dz.z }, 0); p.speed = 15;
  toasts.length = 0;
  const c0 = g.credits;
  // 直接驱动 tracker（player.update 会重算 slip，无法用 g.update 维持漂移姿态）
  const dbg0 = { mode: g.mode, state: g.state, px: p.pos.x, pz: p.pos.z, dx: dz.x, dz: dz.z, r: dz.radius };
  for (let i = 0; i < 300; i++) { p.slip = 0.6; p.speed = 15; g.checkTricks(1 / 60); } // 5s ≈ 45 分 → ★
  const dbg1 = { score: g.trickTracker.state.get(dz.id).score, active: g.trickTracker.state.get(dz.id).active };
  // 离开区域触发结算
  p.pos.x = dz.x + 200; p.slip = 0; p.speed = 0;
  g.checkTricks(1 / 60);
  const dzToast = toasts.find((t) => t.includes('纳尔'));
  ck(!!dzToast, `drift zone result toast ${JSON.stringify({ dbg0, dbg1 })}`);
  const driftScore = g.tricks.drift[dz.id];
  ck(typeof driftScore === 'number' && driftScore >= 44 && driftScore <= 46, `drift score stored ${driftScore} (5s × .6 × 15 = 45 → ★)`);
  ck(g.credits > c0, 'drift reward credits');
  // ---- 跳远点：模拟离地（pos.y 高于地面）后落地 ----
  const jp = g.trickSpots.find((s) => s.kind === 'jump');
  toasts.length = 0;
  const gy = g.heightAt(jp);
  // 起跳点：区内在空中
  p.reset({ x: jp.x - 8, y: gy + 1.5, z: jp.z }, 0);
  // 直接推进 tracker（player.update 会把 pos.y 拉回地面，这里手动维持腾空）
  for (let i = 0; i < 30; i++) { p.pos.y = gy + 1.5; p.speed = 20; p.pos.x += 0.6; g.checkTricks(1 / 60); }
  // 落地（真实物理会把 pos.y 拉到 heightAt）
  p.pos.y = g.heightAt(p.pos); g.checkTricks(1 / 60);

  const jpToast = toasts.find((t) => t.includes('跳'));
  ck(!!jpToast, 'jump result toast');
  ck(typeof g.tricks.jump[jp.id] === 'number' && g.tricks.jump[jp.id] > 5, `jump meters stored ${g.tricks.jump[jp.id]}`);
  // ---- 比赛中不触发 ----
  g.startMode('drag'); g.state = 'running';
  toasts.length = 0; // 清掉 startMode 的「准备…」
  p.reset({ x: cam.x, y: g.heightAt(cam), z: cam.z }, 0); p.speed = 50;
  g.checkTricks(1 / 60);
  p.pos.x += 100; g.checkTricks(1 / 60); // 穿过并离开
  ck(!toasts.some((t) => t.includes('测速') || t.includes('★')), 'tricks do not trigger during race');
  // ---- 存档写入 ----
  g.save();
  const d = save.read(0);
  ck(d.tricks.speedcam[cam.id] === stored, 'tricks persisted (speedcam)');
  ck(typeof d.tricks.drift[dz.id] === 'number', 'tricks persisted (drift)');
  ck(typeof d.tricks.jump[jp.id] === 'number', 'tricks persisted (jump)');
  g.toast = origToast;
  g.toMenu();
  localStorage.removeItem('rg_save_slot0');
  return { checks: checks.length, camToast, dzToast, jpToast, draws };
}
