async () => {
  const { steerInput, cornering, stepChassis } = await import('/js/steering.js');
  const { CAR_SPECS } = await import('/js/cars.js');
  const g = game, p = g.player;
  let checks = 0;
  const check = (cond, msg) => { if (!cond) throw new Error(`chassis-handling: ${msg}`); checks++; };

  // 1. Speed-sensitive turn-in & progressive self-centering return
  const lowIn = Math.abs(steerInput(0, 1, 10, 1 / 60));
  const midIn = Math.abs(steerInput(0, 1, 35, 1 / 60));
  const hiIn = Math.abs(steerInput(0, 1, 58, 1 / 60));
  check(lowIn > midIn && midIn > hiIn && hiIn > 0.05, `speed-sensitive turn-in: ${lowIn.toFixed(3)}>${midIn.toFixed(3)}>${hiIn.toFixed(3)}`);

  const lowRet = Math.abs(steerInput(0.8, 0, 4, 1 / 60) - 0.8);
  const midRet = Math.abs(steerInput(0.8, 0, 34, 1 / 60) - 0.8);
  const hiRet = Math.abs(steerInput(0.8, 0, 62, 1 / 60) - 0.8);
  check(midRet > lowRet && midRet > hiRet && hiRet > lowRet, `progressive self-centering: low=${lowRet.toFixed(3)} mid=${midRet.toFixed(3)} hi=${hiRet.toFixed(3)}`);

  // High-speed partial steering is progressively calmer than low-speed while keeping full-lock envelope
  const partialLow = Math.abs(cornering(0.3, 18, 1, 0, 0, false).yawRate / cornering(1, 18, 1, 0, 0, false).yawRate);
  const partialHi = Math.abs(cornering(0.3, 55, 1, 0, 0, false).yawRate / cornering(1, 55, 1, 0, 0, false).yawRate);
  check(partialHi < partialLow, `high-speed small-steer authority calmer: ${partialHi.toFixed(3)} < ${partialLow.toFixed(3)}`);

  // 2. Second-order chassis spring-damper settles cleanly without ringing/jitter
  const st = { bodyRoll: 0, bodyRollVel: 0, bodyPitch: 0, bodyPitchVel: 0 };
  for (let i = 0; i < 45; i++) stepChassis(st, 0.06, 0.045, 1 / 60, 1);
  check(st.bodyRoll > 0.05 && st.bodyPitch > 0.038, `chassis tracks load: roll=${st.bodyRoll.toFixed(3)} pitch=${st.bodyPitch.toFixed(3)}`);
  let prevP = st.bodyPitch, flips = 0, prevSign = 0;
  for (let i = 0; i < 90; i++) {
    stepChassis(st, 0, 0, 1 / 60, 1);
    const s = Math.sign(st.bodyPitch - prevP);
    if (prevSign && s && s !== prevSign) flips++;
    if (s) prevSign = s;
    prevP = st.bodyPitch;
  }
  check(Math.abs(st.bodyRoll) < 0.002 && Math.abs(st.bodyPitch) < 0.002 && flips <= 1,
    `chassis settles without ringing: roll=${st.bodyRoll.toFixed(4)} pitch=${st.bodyPitch.toFixed(4)} flips=${flips}`);

  // 3. Same-car, same-road dry vs wet vs snow braking distance & pitch/roll dynamics
  const prevSpec = p.spec;
  const prevWet = p.wet, prevSnow = p.snow;
  g.startMode('free'); g.state = 'running';
  g.traffic.forEach((c) => { c.group.visible = false; c.pos.set(-2500, 0, -2500); });
  const R = g.world.sprintRoutes.highway;
  const s0 = R.samples[Math.floor(R.samples.length * 0.3)];
  const yaw0 = Math.atan2(s0.tan.x, s0.tan.z);

  function brakeRun(wet, snow) {
    p.reset({ x: s0.pos.x, y: 0, z: s0.pos.z }, yaw0);
    p.wet = wet; p.snow = snow; p.speed = 34; p.throttleSm = 0;
    const start = p.pos.clone();
    let peakPitch = 0, maxPitchJump = 0, lastPitch = 0;
    for (let i = 0; i < 720 && p.speed > 0.5; i++) {
      g.update(1 / 60, { throttle: 0, brake: 1, steer: 0, handbrake: false });
      peakPitch = Math.max(peakPitch, p.bodyPitch);
      maxPitchJump = Math.max(maxPitchJump, Math.abs(p.bodyPitch - lastPitch));
      lastPitch = p.bodyPitch;
    }
    return { dist: p.pos.distanceTo(start), peakPitch, maxPitchJump };
  }

  const dry = brakeRun(0, 0);
  const wet = brakeRun(1, 0);
  const snow = brakeRun(0.1, 1);
  check(dry.dist > 25 && wet.dist > dry.dist * 1.35 && snow.dist > dry.dist * 1.40,
    `braking distances dry=${dry.dist.toFixed(1)}m wet=${wet.dist.toFixed(1)}m snow=${snow.dist.toFixed(1)}m`);
  check(dry.peakPitch > 0.025 && dry.peakPitch > wet.peakPitch && dry.maxPitchJump < 0.012,
    `brake dive smooth & proportional: dry=${dry.peakPitch.toFixed(3)} wet=${wet.peakPitch.toFixed(3)} jump=${dry.maxPitchJump.toFixed(4)}`);

  // 4. Cornering roll & SUV compliance vs sports car
  function rollRun(specId, wetVal, snowVal) {
    const spec = CAR_SPECS.find((s) => s.id === specId);
    p.spec = spec;
    p.reset({ x: 1050, y: 0, z: 310 }, 0);
    p.wet = wetVal; p.snow = snowVal; p.speed = 20;
    let peakRoll = 0, peakYaw = 0, maxRollJump = 0, lastRoll = 0;
    for (let i = 0; i < 60; i++) {
      g.update(1 / 60, { throttle: 0.4, brake: 0, steer: 1, handbrake: false });
      peakRoll = Math.max(peakRoll, Math.abs(p.bodyRoll));
      peakYaw = Math.max(peakYaw, Math.abs(p.yawRate));
      maxRollJump = Math.max(maxRollJump, Math.abs(p.bodyRoll - lastRoll));
      lastRoll = p.bodyRoll;
    }
    return { peakRoll, peakYaw, maxRollJump };
  }
  const ferrariDry = rollRun('ferrari', 0, 0);
  const ferrariWet = rollRun('ferrari', 1, 0);
  const ferrariSnow = rollRun('ferrari', 0.1, 1);
  const jeepDry = rollRun('jeep392', 0, 0);
  check(ferrariDry.peakRoll > 0.025 && ferrariDry.maxRollJump < 0.012,
    `smooth cornering roll: ${ferrariDry.peakRoll.toFixed(3)} jump=${ferrariDry.maxRollJump.toFixed(4)}`);
  check(ferrariDry.peakYaw > ferrariWet.peakYaw && ferrariDry.peakYaw > ferrariSnow.peakYaw,
    `cornering yaw drops on wet/snow: dry=${ferrariDry.peakYaw.toFixed(2)} wet=${ferrariWet.peakYaw.toFixed(2)} snow=${ferrariSnow.peakYaw.toFixed(2)}`);
  check(jeepDry.peakRoll > ferrariDry.peakRoll * 1.05,
    `SUV rolls more than sports car: jeep=${jeepDry.peakRoll.toFixed(3)} ferrari=${ferrariDry.peakRoll.toFixed(3)}`);

  // Restore
  p.spec = prevSpec; p.wet = prevWet; p.snow = prevSnow;
  g.toMenu();
  return {
    checks,
    brakingM: { dry: +dry.dist.toFixed(1), wet: +wet.dist.toFixed(1), snow: +snow.dist.toFixed(1) },
  };
}
