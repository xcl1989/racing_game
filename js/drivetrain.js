// Arcade axle model. frontShare is the nominal fraction of engine torque sent
// forward; diffLock is a game tuning value, not a factory specification.
const clamp01 = x => Math.min(1, Math.max(0, x));

export function driveForces(out, spec, demand, speed, steer, wet, loose) {
  out.accel = demand;
  out.turn = out.align = 1;
  if (demand <= 0 || speed < 0) return;

  const front = spec.frontShare ?? .5;
  const lock = spec.diffLock ?? 0;
  const bend = Math.abs(steer) * clamp01(speed / 12);
  const grip = spec.grip * (1 - .36 * wet) * (1 - .33 * loose);
  // Acceleration unloads the front axle. Open diffs limit both wheels to
  // the lighter inside wheel; locking recovers a fraction of the lost thrust.
  const transfer = .085 * clamp01(demand / 14);
  const capacity = 31 * grip * (1 - .32 * bend * (1 - lock));
  const frontCap = capacity * (.51 - transfer) * (1 - .32 * bend);
  const rearCap = capacity * (.49 + transfer) * (1 - .21 * bend);
  const f = Math.min(frontCap, demand * front);
  const r = Math.min(rearCap, demand * (1 - front));
  out.accel = f + r;
  if (front > 0 && front < 1) {
    // Center coupling can redirect some excess torque to the axle with headroom.
    out.accel += Math.min(demand - out.accel, frontCap + rearCap - out.accel) * lock;
  }
  // A driven front axle spends steering grip on power. Rear saturation rotates
  // the chassis and slows travel-heading recovery. Never steer without input.
  const frontLoad = f / frontCap;
  const rearLoad = r / rearCap;
  // Shared load cancels: only the axle closer to saturation biases yaw.
  // Fade near center to preserve fine steering corrections on long straights.
  const bias = rearLoad - frontLoad;
  const balance = bend * clamp01((bend - .15) * 4) * bias * ((bias > 0 ? .22 : .32) + .10 * lock);
  out.turn = 1 + balance;
  out.align = 1 - 1.35 * balance;
}
