// qa/scenarios/landmarks.js — P16.1 地标与观景台：构建、发现、传送、存档兼容
async () => {
  const { SaveManager } = await import('/js/save.js');
  const g = game, ok = (c, m) => { if (!c) throw Error(m); };
  const checks = [];
  const ck = (cond, msg) => { ok(cond, msg); checks.push(msg); };
  const scene = window.scene;
  const group = scene.getObjectByName('landmarks');
  ck(!!group, 'landmark group exists');
  ck(g.landmarks.length === 3, `3 landmarks defined (${g.landmarks.length})`);
  // 每个地标离路 ≥ 6m、不压建筑、贴地
  for (const lm of g.landmarks) {
    const d = g.world.distToRoads(lm.x, lm.z);
    ck(d >= 6 && d <= 18, `${lm.id}: road clearance ${d.toFixed(1)} m in [6,18]`);
    ck(!g.world.bldColliders.some((b) => Math.abs(lm.x - b.x) < b.hw && Math.abs(lm.z - b.z) < b.hd), `${lm.id}: not inside building`);
  }
  // 批次：5 种材质 + 1 个发光球 = 6 draw calls
  let draws = 0; group.traverse((m) => { if (m.isMesh) draws++; });
  ck(draws <= 7, `landmarks draw calls ${draws} <= 7`);
  // ---- 存档：旧档无 discovered ----
  localStorage.setItem('rg_save_slot0', JSON.stringify({ v: 1, name: 'P16 地标', car: 'ferrari', credits: 100, owned: ['ferrari'], bests: {}, raceLog: {} }));
  const save = new SaveManager(); save.lastSlot = 0;
  const d0 = save.read(0);
  ck(Array.isArray(d0.discovered) && d0.discovered.length === 0, 'legacy slot normalizes discovered=[]');
  g.attachSave(0, d0, save);
  ck(g.discovered.length === 0 && g.credits === 100, 'attachSave loads discovered & credits');
  // ---- 发现：漫游中进入半径 ----
  g.startMode('free'); g.state = 'running';
  const lm0 = g.landmarks[0];
  const p = g.player;
  p.reset({ x: lm0.x, y: g.heightAt(lm0), z: lm0.z }, 0);
  const c0 = g.credits;
  g.update(1 / 60, { steer: 0, throttle: 0, brake: 0, handbrake: false });
  ck(g.discovered.includes(lm0.id), `discovered ${lm0.id} on proximity`);
  ck(g.credits === c0 + lm0.reward + 15, `reward +${lm0.reward} credits`);
  // 重复不奖励
  g.update(1 / 60, { steer: 0, throttle: 0, brake: 0, handbrake: false });
  ck(g.credits === c0 + lm0.reward + 15, 'no duplicate reward');
  // 存档已写入
  const d1 = save.read(0);
  ck(JSON.stringify(d1.discovered) === JSON.stringify([lm0.id]), 'discovered persisted');
  // 比赛中不触发发现
  g.startMode('drag'); g.state = 'running';
  const lm1 = g.landmarks[1];
  p.reset({ x: lm1.x, y: g.heightAt(lm1), z: lm1.z }, 0);
  g.update(1 / 60, { steer: 0, throttle: 0, brake: 0, handbrake: false });
  ck(!g.discovered.includes(lm1.id), 'no discovery during race');
  // ---- 传送 ----
  ck(g.teleportTo(lm0.id) === false, 'teleport rejected during race');
  g.returnToFree(); g.state = 'running';
  ck(g.teleportTo(lm1.id) === false, 'teleport to undiscovered rejected');
  p.speed = 40;
  ck(g.teleportTo(lm0.id) === true, 'teleport to discovered ok');
  ck(p.speed === 0, 'speed reset to 0 after teleport');
  const near = g.world.distToRoads(p.pos.x, p.pos.z);
  ck(near < 6, `teleport lands on/near road (${near.toFixed(1)} m)`);
  ck(Math.abs(p.pos.y - g.heightAt(p.pos)) < 0.5, 'teleport lands on ground');
  ck(Number.isFinite(p.yaw), 'yaw valid after teleport');
  // 大地图：选中已发现地标 → 传送按钮可见且可用；未发现 → 不出现
  g.openBigMap();
  g.setMapPick(lm0.x, lm0.z, lm0.name, lm0.id);
  const btn = document.getElementById('btn-teleport');
  ck(btn.style.display !== 'none' && !btn.disabled, 'teleport button enabled for discovered landmark in free roam');
  g.setMapPick(lm1.x, lm1.z, lm1.name, lm1.id);
  ck(btn.disabled, 'teleport button disabled for undiscovered landmark');
  g.closeBigMap();
  // 地图绘制不报错（已发现 1 个）
  g.mapView.drawBig(g); g.mapView.drawMini(g);
  checks.push('map draws with landmarks');
  // 清理：恢复现场
  g.toMenu();
  localStorage.removeItem('rg_save_slot0');
  return { checks: checks.length, landmarks: g.landmarks.map((l) => [l.id, +l.x.toFixed(0), +l.z.toFixed(0), +g.world.distToRoads(l.x, l.z).toFixed(1)]), draws };
}
