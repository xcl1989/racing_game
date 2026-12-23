const clamp = (x, min, max) => Math.max(min, Math.min(max, x));
const smooth = (lo, hi, x) => {
  const t = clamp((x - lo) / (hi - lo), 0, 1);
  return t * t * (3 - 2 * t);
};
export const damp = (from, to, dt, rate) => from + (to - from) * (1 - Math.exp(-dt * rate));
export const angleDelta = (from, to) => Math.atan2(Math.sin(to - from), Math.cos(to - from));

// P44: speed-sensitive turn-in, progressive self-centering return, and composed counter-steer.
export function steerInput(current, input, speed, dt) {
  const target = -clamp(input, -1, 1);
  const v = Math.abs(speed);
  const high = smooth(12, 58, v);
  const absCur = Math.abs(current), absTgt = Math.abs(target);
  let rate;
  if (!target || absTgt < absCur) {
    // Natural caster self-centering: gentle at parking speed, crisp mid-speed, damped at 200+ km/h.
    rate = 11.5 + 7.5 * smooth(6, 36, v) * (1 - 0.35 * smooth(36, 65, v));
  } else if (current && Math.sign(target) !== Math.sign(current)) {
    // Active counter-steer stays responsive without snapping the nose on high-speed highways.
    rate = 18.5 - 4.5 * smooth(20, 60, v);
  } else {
    // Turn-in progressively weights up toward 210+ km/h for planted lane changes.
    rate = 17.5 - 10.5 * high;
  }
  return damp(current, target, dt, rate);
}

// Input-only assist: trim power under sustained large steering, without reading the road.
export function turnAssist(steer, speed, handbrake) {
  const amount = Math.abs(steer);
  const tight = smooth(.45, .92, amount);
  const forward = Math.max(0, speed);
  return {
    power: 1 - .88 * tight * smooth(9, 15, forward),
    slow: handbrake ? 0 : 8.6 * tight * smooth(9.5, 16, forward)
      * (1 - .55 * smooth(22, 42, forward)),
  };
}

export function cornering(steer, speed, grip, wet, surface, handbrake) {
  const v = Math.abs(speed);
  const amount = Math.abs(steer);
  const high = smooth(15, 45, v);
  const veryHigh = smooth(32, 62, v);
  const drift = handbrake ? smooth(5, 16, v) : 0;
  const kinematic = v * (.194 - .035 * smooth(9, 22, v)) * grip;
  const lateralCap = 9.8 * grip * (1.92 - .57 * high) * (1 - .23 * wet) * (1 - .39 * surface);
  const limit = lateralCap / Math.max(1, v);
  const maxYaw = kinematic / (1 + (kinematic / limit) ** 4) ** .25;
  // Apply the grip envelope to full lock first, so partial steering retains fine high-speed authority.
  const response = amount * (1 - (.23 + .32 * high + .12 * veryHigh) * (1 - amount));
  const load = response * (maxYaw / limit);
  return {
    yawRate: Math.sign(steer * speed) * maxYaw * response * (1 + .48 * drift),
    alignRate: (25 - 7 * high - 5 * smooth(.65, 1, load))
      * (1 - .45 * surface) * (1 - .28 * wet) * (1 - .78 * drift),
    wheel: steer * (.48 - .26 * smooth(8, 50, v)),
  };
}

// P44: critically/near-critically damped 2nd-order chassis spring-damper (zero ringing, zero heap alloc).
export function stepChassis(state, targetRoll, targetPitch, dt, stiffness = 1) {
  const h = Math.min(Math.max(dt, 0), 0.05);
  if (h <= 0) return;
  const steps = h > 0.025 ? 2 : 1;
  const stepDt = h / steps;
  const wRoll = 9.2 * stiffness;
  const cRoll = 2 * 0.86 * wRoll;
  const wPitch = 10.2 * stiffness;
  const cPitch = 2 * 0.88 * wPitch;
  for (let i = 0; i < steps; i++) {
    const aRoll = wRoll * wRoll * (targetRoll - state.bodyRoll) - cRoll * state.bodyRollVel;
    state.bodyRollVel += aRoll * stepDt;
    state.bodyRoll = clamp(state.bodyRoll + state.bodyRollVel * stepDt, -0.088, 0.088);

    const aPitch = wPitch * wPitch * (targetPitch - state.bodyPitch) - cPitch * state.bodyPitchVel;
    state.bodyPitchVel += aPitch * stepDt;
    state.bodyPitch = clamp(state.bodyPitch + state.bodyPitchVel * stepDt, -0.044, 0.060);
  }
}

export function cruiseThrottle(cruise, speed, steer, dt, config) {
  const { KP, KI, MAX_I } = config;
  const bend = smooth(.18, .75, Math.abs(steer));
  const gap = cruise.target - speed;
  if (bend > .05) cruise.integral = damp(cruise.integral, 0, dt, 8 * bend);
  else if (Math.abs(gap) > .02) cruise.integral = clamp(cruise.integral + gap * dt, -MAX_I, MAX_I);
  return clamp(KP * gap + KI * cruise.integral, 0, 1) * (1 - bend);
}
