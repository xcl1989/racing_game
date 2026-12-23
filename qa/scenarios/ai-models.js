// qa/scenarios/ai-models.js — P15 比赛 AI 按赛事选车：验证车型池切换与赛事结果不变。
async () => {
  const { raceFinishDistance } = await import('/js/race-rules.js');
  const g = game;
  const ok = (c, m) => { if (!c) throw Error(m); };
  const draws = (car) => { let d = 0; car.group.traverse((m) => { if (m.isMesh) d += Array.isArray(m.material) ? m.geometry.groups.length : 1; }); return d; };
  // 程序化 SUV 的轮 mesh 无 name（cars.js 工厂不命名）；GLB 车模的轮 mesh 带 glTF 物件名
  const isProcedural = (car) => car.wheels.length > 0 && car.wheels.every((w) => w.meshes.every((m) => !m.name));
  const isSuv = (car) => isProcedural(car) && draws(car) >= 60; // 兜底 Ferrari 也是程序化但 ≈ 52
  const results = [];
  // P47: road-races.js, 30 Hz, wet=0.65. Keep unchanged highway/offroad snapshots.
  const baseline = {
    race: [267.3, 252.91, 246.96],
    sprint_highway: [73.82, 66.79, 61.8],
    sprint_canyon: [78.13, 69.39, 64.09],
    sprint_lakeside: [31, 27.26, 27.22],
    offroad_stampede: [58.64, 54.62, 53.05],
    sprint_summit: [71.26, 53.32, 47.45],
    race_city: [122.98, 104.57, 99.62],
  };
  for (const ev of g.events.filter((e) => e.mode === 'race' || e.route)) {
    g.startMode(ev.mode, ev);
    const R = ev.route || g.track, finish = raceFinishDistance(R, g.program, g.sprint?.cps.at(-1).distance);
    const modelsAtStart = g.ais.map((a) => ({ draws: draws(a), suv: isSuv(a) }));
    let n = 0;
    while (g.ais.some((a) => a.finishTime == null) && n < 15000) {
      n++;
      const snap = g.ais.map((a) => ({ total: a.total, speed: a.speed, lane: a.lane, finishTime: a.finishTime }));
      g.ais.forEach((a, i) => a.updateRace(1 / 30, R, snap.filter((_, j) => i !== j), 0.65, n / 30, finish));
    }
    const times = g.ais.map((a) => +a.finishTime.toFixed(2));
    const key = ev.key || ev.mode;
    const sameTimes = baseline[key] ? JSON.stringify(times) === JSON.stringify(baseline[key]) : null;
    const expectRough = ev.mode === 'offroad';
    const suvCount = modelsAtStart.filter((m) => m.suv).length;
    results.push({ key, times, sameTimes, modelsAtStart: modelsAtStart.map((m) => m.draws), suvCount, expectRough });
    if (baseline[key]) ok(sameTimes, `${key}: AI finish times changed ${JSON.stringify(times)} vs ${JSON.stringify(baseline[key])}`);
    else ok(g.ais.every((a) => Number.isFinite(a.finishTime)), `${key}: no AI finish time`);
    if (expectRough) ok(suvCount >= 1, `${key}: offroad expected SUVs, got ${suvCount}`);
    else ok(suvCount === 0, `${key}: road race should not use SUVs, got ${suvCount}`);
  }
  g.startMode('free');
  ok(g.ais.every((a) => !isSuv(a)), 'free roam AI should be road pool');
  g.toMenu();
  return { checks: results.length * 2 + 1, results };
}
