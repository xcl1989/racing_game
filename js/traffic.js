import { updatePassing } from './traffic-maneuvers.js';
import { paceProfile } from './race-rules.js';

export function prepareTraffic(route) {
  route.trafficPace = paceProfile(route, 3.6);
}

// Reusable per-frame scratch buffers (zero per-frame heap allocation).
let capLen = 0;
let fxArr = new Float64Array(0);
let fzArr = new Float64Array(0);
let prioArr = new Int8Array(0);
let visitStamp = new Int32Array(0);
let stampSeq = 1;

function ensureScratch(n) {
  if (n <= capLen) return;
  capLen = Math.max(n, 64);
  fxArr = new Float64Array(capLen);
  fzArr = new Float64Array(capLen);
  prioArr = new Int8Array(capLen);
  visitStamp = new Int32Array(capLen);
}

function routePriority(car) {
  const r = car.route;
  if (!r) return 2;
  if (r.priorityAt) {
    const len = r.length || 1;
    const phase = r.closed ? ((car.total / len) % 1 + 1) % 1 : Math.max(0, Math.min(1, car.total / len));
    return r.priorityAt(phase);
  }
  if (Number.isFinite(r.trafficPriority)) return r.trafficPriority;
  if (r.trafficConnector) return 1;
  return car.baseSpeed >= 24 ? 4 : car.baseSpeed >= 17 ? 3 : 2;
}

export function trafficTargets(cars, lights, signalAt, wet, dt = 1 / 30, player = null) {
  const n = cars.length;
  ensureScratch(n);
  const stepDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 1 / 30;
  const brake = 3.6 * (1 - 0.22 * wet);
  const headway = 0.55 + 0.25 * wet;

  for (let i = 0; i < n; i++) {
    const car = cars[i];
    if (car.route?.passingBlocked) updatePassing(car,cars,player,wet,stepDt);
    fxArr[i] = Math.sin(car.yaw);
    fzArr[i] = Math.cos(car.yaw);
    prioArr[i] = routePriority(car);
    if (car._recoverTimer > 0) car._recoverTimer = Math.max(0, car._recoverTimer - stepDt);
  }

  for (let i = 0; i < n; i++) {
    const car = cars[i];
    if (!car.group.visible) continue;
    const { pos, speed, route } = car;
    const fx = fxArr[i], fz = fzArr[i];
    const myPrio = prioArr[i];
    const myLen = car.trafficLength || 4.8;
    const recovering = (car._recoverTimer || 0) > 0;

    const baseCap = route.trafficPace?.(car.total, wet) ?? car.baseSpeed;
    let cap = baseCap;
    let blockedBySignal = false;
    let yieldTo = -1;
    let inlineBlocked = false;

    // 1. Traffic signals + anti-box-blocking
    for (let li = 0; li < lights.length; li++) {
      const light = lights[li];
      const lx = light.pos.x - pos.x, lz = light.pos.z - pos.z;
      const front = lx * fx + lz * fz, lateral = lx * fz - lz * fx;
      if (front < 6.4 || front > 50 || Math.abs(lateral) > 5.3) continue;
      const axis = Math.abs(fx) > Math.abs(fz) ? 'x' : 'z';
      const phase = signalAt(light, axis);
      const room = Math.max(0, front - 9.2);
      if (phase === 0 || (phase === 1 && speed * speed <= 2 * brake * room)) {
        const sigCap = Math.sqrt(2 * brake * room);
        if (sigCap < cap) {
          cap = sigCap;
          yieldTo = -1;
          inlineBlocked = false;
        }
        if (room < 4.0 && sigCap < 2.2) blockedBySignal = true;
      } else if (phase === 2 && front >= 8.5 && front <= 22 && !recovering) {
        for (let j = 0; j < n; j++) {
          if (j === i) continue;
          const other = cars[j];
          if (!other.group.visible || other.speed >= 0.8 || Math.abs(pos.y - other.pos.y) > 2) continue;
          const ox = other.pos.x - pos.x, oz = other.pos.z - pos.z;
          const oFront = ox * fx + oz * fz, oLat = ox * fz - oz * fx;
          const heading = fx * fxArr[j] + fz * fzArr[j];
          if (heading > 0.7 && Math.abs(oLat) < 2.2 && oFront > front + 4.5 && oFront < front + 16.5) {
            const holdCap = Math.sqrt(2 * brake * Math.max(0, front - 9.5));
            if (holdCap < cap) {
              cap = holdCap;
              yieldTo = j;
              inlineBlocked = false;
            }
            break;
          }
        }
      }
    }

    // 2. Pairwise car-following, U-turn avoidance, ramp merging, and intersection right-of-way
    for (let j = 0; j < n; j++) {
      if (j === i) continue;
      const other = cars[j];
      if (!other.group.visible || Math.abs(pos.y - other.pos.y) > 2) continue;

      const lenSum = (myLen + (other.trafficLength || 4.8)) * 0.5;
      const minGap = lenSum + 2.2;

      // 2a. Exact arc-distance following on the same route & lane (handles curves, hairpins, U-turn endpoints)
      if (!car.turn && other.route === route && other.dir === car.dir &&
          (Math.abs(other.lane - car.lane) < 2.2 ||
           (other.changeTo && (other.changeTo === car.lane || other.changeFrom === car.lane)))) {
        let ds = (other.total - car.total) * car.dir;
        if (route.closed) ds = ((ds % route.length) + route.length) % route.length;
        if (ds > 0.05 && ds < 55) {
          const otherV = other.turn ? 0 : Math.max(0, other.speed);
          let followCap;
          if (ds <= minGap) {
            const tight = Math.max(0, (ds - lenSum * 0.92) / Math.max(0.6, minGap - lenSum * 0.92));
            followCap = Math.max(0, otherV * tight - 0.6);
          } else {
            followCap = Math.sqrt(otherV * otherV + 2 * brake * Math.max(0, ds - minGap - speed * headway));
          }
          if (followCap < cap) {
            cap = followCap;
            yieldTo = j;
            inlineBlocked = true;
          }
          continue;
        }
      }

      const x = other.pos.x - pos.x, z = other.pos.z - pos.z;
      const front = x * fx + z * fz, lateral = x * fz - z * fx;
      if (front < -12 || front > 55 || Math.abs(lateral) > 45) continue;

      // 2a-turn. Yield cleanly to a vehicle executing a U-turn directly in our forward corridor
      if (other.turn && front > 0 && front < 32 && Math.abs(lateral) < 4.6) {
        const turnCap = Math.sqrt(2 * brake * Math.max(0, front - (lenSum + 2.6)));
        if (turnCap < cap) {
          cap = turnCap;
          yieldTo = j;
          inlineBlocked = true;
        }
        continue;
      }

      const ox = fxArr[j], oz = fzArr[j];
      const heading = fx * ox + fz * oz;
      const cross = fx * oz - fz * ox;
      const otherPrio = prioArr[j];
      const corridorW = 2.15 + Math.min(0.6, Math.max(0, front) * 0.015);

      // 2b. Inline / shared-corridor car-following
      if (front > 0 && heading > 0.52 && Math.abs(lateral) < corridorW) {
        const otherV = Math.max(0, other.speed * heading);
        let followCap;
        if (front <= minGap) {
          const tight = Math.max(0, (front - lenSum * 0.92) / Math.max(0.6, minGap - lenSum * 0.92));
          followCap = Math.max(0, otherV * tight - 0.6);
        } else {
          followCap = Math.sqrt(otherV * otherV + 2 * brake * Math.max(0, front - minGap - speed * headway));
        }
        if (followCap < cap) {
          cap = followCap;
          yieldTo = j;
          inlineBlocked = true;
        }
        continue;
      }

      // 2c. Shallow-angle & parallel highway/street ramp merges (heading >= 0.52)
      if (heading >= 0.52 && Math.abs(lateral) < 16) {
        if (Math.abs(cross) > 0.03) {
          const enter = (x * oz - z * ox) / cross;
          const otherEnter = (x * fz - z * fx) / cross;
          // Only yield if the merge point is genuinely ahead of our front bumper (enter > 3.5)
          if (enter > 3.5 && enter < 56 && otherEnter > -5 && otherEnter < 56) {
            if (recovering && other.speed < 0.6) continue;
            const otherOccupied = otherEnter > -4.5 && otherEnter < 6.0;
            let mustYield = false;
            if (otherOccupied) {
              mustYield = true;
            } else if (myPrio < otherPrio) {
              const tMe = enter / Math.max(4, speed);
              const tOther = Math.max(0, otherEnter) / Math.max(4, other.speed, other.baseSpeed * 0.65);
              if (otherEnter < 12 || tOther < tMe + 2.4) mustYield = true;
            } else if (myPrio === otherPrio && other.speed > 0.6) {
              const tMe = enter / Math.max(4, speed);
              const tOther = Math.max(0, otherEnter) / Math.max(3, other.speed);
              if ((otherEnter < enter - 2.0 || (Math.abs(otherEnter - enter) <= 2.0 && j < i)) && tOther < tMe + 1.5) {
                mustYield = true;
              }
            }
            if (mustYield) {
              const mergeRoom = Math.max(0, enter - (lenSum + 2.6));
              const mergeCap = Math.sqrt(2 * brake * mergeRoom);
              if (mergeCap < cap) {
                cap = mergeCap;
                yieldTo = j;
                inlineBlocked = false;
              }
            }
            continue;
          }
        }
        // Nearly parallel taper: lower-priority merging vehicle slots smoothly behind adjacent mainline vehicle
        if (heading >= 0.88 && myPrio < otherPrio && Math.abs(lateral) < 6.2 && front >= -6.5 && front < 24) {
          if (recovering && other.speed < 0.6) continue;
          const slotCap = front >= -1.5
            ? Math.max(0, other.speed - 4.0)
            : Math.max(0, other.speed - 6.0);
          if (slotCap < cap) {
            cap = slotCap;
            yieldTo = j;
            inlineBlocked = false;
          }
        }
        continue;
      }

      // 2d. Crossing & acute-angle intersections (covers orthogonal & acute merges like swLink × highway)
      if (heading < 0.52 && heading > -0.96 && Math.abs(cross) > 0.08) {
        const enter = (x * oz - z * ox) / cross;
        const otherEnter = (x * fz - z * fx) / cross;
        if (enter <= 3.5 || enter > 40 || otherEnter < -4.5 || otherEnter > 40) continue;
        // Do not yield to cross-traffic holding behind its own red light
        if (other._blockedBySignal && other.speed < 0.5 && otherEnter > 5.0) continue;
        // During deadlock recovery, creep past stopped cross-blockers to break the lock
        if (recovering && other.speed < 0.6) continue;

        const otherOccupied = otherEnter > -4.5 && otherEnter < 5.5;
        let mustYield = false;
        if (otherOccupied) {
          mustYield = true;
        } else if (other.speed > 0.8) {
          const tMe = enter / Math.max(4.5, speed);
          const tOther = Math.max(0, otherEnter) / Math.max(2.5, other.speed);
          if (myPrio < otherPrio && tOther < tMe + 2.0) {
            mustYield = true;
          } else if (myPrio === otherPrio && tOther < tMe + 1.15 && (otherEnter < enter - 1.5 || j < i)) {
            mustYield = true;
          } else if (myPrio > otherPrio && otherEnter < 8.0 && tOther < tMe + 0.65) {
            mustYield = true;
          }
        }
        if (mustYield) {
          const crossRoom = Math.max(0, enter - (lenSum + 2.0));
          const crossCap = Math.sqrt(2 * brake * crossRoom);
          if (crossCap < cap) {
            cap = crossCap;
            yieldTo = j;
            inlineBlocked = false;
          }
        }
      }
    }

    car._baseCap = baseCap;
    car._blockedBySignal = blockedBySignal;
    car._inlineBlocked = cap < 2.2 && !blockedBySignal && inlineBlocked;
    car._yieldTo = cap < 2.2 && !blockedBySignal ? yieldTo : -1;
    car.trafficTarget = cap;
  }

  // 3. Deadlock detection & deterministic congestion recovery (preserves red-light queues)
  for (let i = 0; i < n; i++) {
    const car = cars[i];
    if (!car.group.visible) continue;
    if (car.speed < 0.45 && !car.turn && !car._blockedBySignal && car._yieldTo >= 0) {
      car._yieldWait = (car._yieldWait || 0) + stepDt;
    } else {
      car._yieldWait = 0;
    }
  }

  for (let i = 0; i < n; i++) {
    const car = cars[i];
    if (!car.group.visible || (car._yieldWait || 0) < 2.0) continue;

    stampSeq++;
    let cur = i;
    let signalChain = false;
    let anyRecovering = false;
    let cycle = false;
    let bestFree = -1;
    let bestFreeScore = -1e9;
    let head = i;

    for (let hops = 0; hops < 16 && cur >= 0; hops++) {
      const c = cars[cur];
      if (!c) break;
      if (c._blockedBySignal) { signalChain = true; break; }
      if ((c._recoverTimer || 0) > 0) { anyRecovering = true; break; }
      if (visitStamp[cur] === stampSeq) { cycle = true; break; }
      visitStamp[cur] = stampSeq;
      head = cur;
      if (!c._inlineBlocked) {
        const score = prioArr[cur] * 10000 + Math.min(999, Math.floor((c._yieldWait || 0) * 10)) - cur;
        if (score > bestFreeScore) { bestFreeScore = score; bestFree = cur; }
      }
      cur = c._yieldTo;
    }

    if (signalChain || anyRecovering) continue;
    if (cycle || (car._yieldWait || 0) >= 4.0) {
      const winnerIdx = bestFree >= 0 ? bestFree : head;
      const winner = cars[winnerIdx];
      if (winner && !winner._blockedBySignal && !winner._inlineBlocked) {
        winner._recoverTimer = 3.5;
        winner._yieldWait = 0;
        winner.trafficTarget = Math.min(winner._baseCap ?? winner.baseSpeed, Math.max(winner.trafficTarget, 6.0));
      }
    }
  }
}
