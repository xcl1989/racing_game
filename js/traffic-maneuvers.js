// P50: lane offsets are relative to travel direction, for both carriageways.
import * as THREE from 'three';

const CRUISE = -7.5, PASS = -2.6;
const wrap = (d, length) => d - length * Math.round(d / length);

// Mark no-change zones once, including both tapers of the interchange.
export function preparePassing(world, graph) {
  const road = world.highway, samples = road.samples, n = samples.length - 1;
  const blocked = new Uint8Array(n);
  const radius = Math.ceil(155 * n / road.length);
  function block(index) {
    for (let k=-radius; k<=radius; k++) blocked[(index+k+n)%n] = 1;
  }
  for (let i=0; i<n; i++) {
    if (world.northInterchange.replacesCurb(i) || samples[i].w < 19) block(i);
  }
  for (const [a,b,x,z] of graph.junctions) {
    if (a !== 'highway' && b !== 'highway') continue;
    let best = Infinity, at = 0;
    for (let i=0; i<n; i++) {
      const p = samples[i].pos, d = (p.x-x)**2 + (p.z-z)**2;
      if (d<best) { best=d; at=i; }
    }
    block(at);
  }
  road.passingBlocked = blocked;
  // The connector folds back across live motorway lanes. Turn patrols around
  // on its straight approach, leaving the actual road and player routing intact.
  world.swLink.patrolEnd = world.swLink.length - 60;
  world.westLake.patrolStart = 32;
  // The commuter westbound leg originally ran at z=483.5, just 1.3 m
  // from eastbound city traffic. Ease it onto the correct half of the street.
  const commute = world.northInterchange.traffic;
  const ends = commute.curve.getCurveLengths();
  commute.patrolOffset = distance => {
    const s = ((distance % commute.length)+commute.length)%commute.length;
    return -5.7 * THREE.MathUtils.smoothstep(s,ends[2]+2,ends[3]+5) *
      (1-THREE.MathUtils.smoothstep(s,ends[4]-5,ends[5]-2));
  };
}

function clearLane(car, target, cars, player, wet) {
  const road = car.route;
  const fx = Math.sin(car.yaw), fz = Math.cos(car.yaw);
  for (let i=0; i<cars.length + (player ? 1 : 0); i++) {
    const other = i===cars.length ? player : cars[i];
    if (other===car || (other!==player && !other.group.visible) || Math.abs(other.pos.y-car.pos.y)>2.5) continue;
    let gap, speed;
    if (other.route===road) {
      if (other.dir!==car.dir) continue;
      gap = wrap((other.total-car.total)*car.dir,road.length);
      if (Math.abs(other.lane-target)>2.6 && other.changeTo!==target && other.changeFrom!==target) continue;
      speed = other.speed;
    } else {
      const x=other.pos.x-car.pos.x, z=other.pos.z-car.pos.z;
      gap = x*fx+z*fz;
      if (Math.abs(gap)>145 || Math.abs(x*fz-z*fx+car.lane-target)>3.6) continue;
      speed = other.speed*Math.cos(other.yaw-car.yaw);
    }
    const closing = gap>=0 ? car.speed-speed : speed-car.speed;
    const margin = 8 + .45*Math.max(0,gap>=0 ? car.speed : speed) + wet*6;
    if (Math.abs(gap)<margin + Math.max(0,closing)*3.4) return false;
  }
  return true;
}

function leader(car,cars) {
  let nearest = 58, found = null;
  for (let i=0; i<cars.length; i++) {
    const other = cars[i];
    if (other===car || !other.group.visible || other.route!==car.route || other.dir!==car.dir ||
        Math.abs(other.lane-CRUISE)>2.5) continue;
    const d = wrap((other.total-car.total)*car.dir,car.route.length);
    if (d>0 && d<nearest) { nearest=d; found=other; }
  }
  if (!found || found.changeTo || found.speed<9 || nearest<15) return null;
  return car.baseSpeed-found.baseSpeed >= (car.patient ? 4 : 2) ? found : null;
}

function release(car) {
  car.changeTo = car.changeFrom = car.indicator = 0;
  car.changeTime = 0;
  car.changeWait = 2;
}

export function updatePassing(car,cars,player,wet,dt) {
  const road = car.route, blocked = road.passingBlocked;
  if (!blocked || !car.group.visible) return;
  const index = Math.round(car.total/road.length*blocked.length);
  const restricted = blocked[(index%blocked.length+blocked.length)%blocked.length];
  if (!car.changeTo) {
    car.changeWait = Math.max(0,(car.changeWait || 0)-dt);
    if (car.changeWait || restricted || car.speed<10 || car.reaction>0) return;
    const returning = car.lane===PASS;
    const target = returning ? CRUISE : PASS;
    if (!returning && !leader(car,cars)) return;
    if (!clearLane(car,target,cars,player,wet)) return;
    car.changeFrom = car.lane;
    car.changeTo = target;
    car.changeTime = -.85;
    car.indicator = Math.sign(target-car.lane);
    car.blinkTime = 0;
    car.changeDuration = (car.patient ? 2.5 : 2.1) + wet*.45;
  }
  // Recheck the reservation throughout the signal lead-in, before moving laterally.
  if (car.changeTime<0 && (restricted || !clearLane(car,car.changeTo,cars,player,wet) ||
      (car.changeTo===PASS && !leader(car,cars)))) return release(car);
  car.changeTime += dt;
  const blend = THREE.MathUtils.smoothstep(car.changeTime,0,car.changeDuration);
  car.lane = THREE.MathUtils.lerp(car.changeFrom,car.changeTo,blend);
  if (blend===1) { car.lane=car.changeTo; release(car); }
}

// CurvePath sections alternate straight / rounded corner. Read actual curve lengths
// so shortcut turns, reverse patrols and the closed seam all use the same rule.
export function citySignal(car) {
  const {curve,length,closed} = car.route;
  const limits = curve.getCurveLengths();
  const pos = closed ? ((car.total%length)+length)%length : car.total;
  for (let i=1; i<limits.length; i+=2) {
    const start = limits[i-1], end = limits[i];
    const mid = (start+end)*.5, half = (end-start)*.5;
    const d = (closed ? wrap(mid-pos,length) : mid-pos)*car.dir;
    if (d>=-half && d<=half+Math.max(12,car.speed*1.7)) return -car.dir;
  }
  return 0;
}

// A single batched pair of amber lamps per signalling vehicle. No per-car light sources.
export function createTrafficSignals(scene, cars, world) {
  const lamps = new THREE.InstancedMesh(new THREE.BoxGeometry(.23,.12,.11),
    new THREE.MeshBasicMaterial({color:0xffa20b,toneMapped:false}),cars.length*2);
  lamps.name = 'traffic-indicators'; lamps.frustumCulled=false;
  lamps.userData.skipGBuffer=true; lamps.visible=false;
  lamps.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  scene.add(lamps);
  const pose = new THREE.Object3D();
  return function update(dt,camera) {
    lamps.count = 0;
    for (let i=0; i<cars.length; i++) {
      const car = cars[i];
      if (!car.group.visible) continue;
      if (car.route===world.cityRoute || car.route.id?.startsWith('city-via-')) {
        const sign = citySignal(car);
        if (sign!==car.indicator) car.blinkTime=0;
        car.indicator = sign;
      }
      if (!car.indicator) continue;
      car.blinkTime = ((car.blinkTime||0)+dt)%.72;
      if (car.blinkTime>.38 || camera.position.distanceToSquared(car.pos)>100**2) continue;
      const bus = car.group.userData.trafficRole==='bus';
      const side = car.indicator*(bus ? .88 : .67);
      const sin = Math.sin(car.yaw), cos = Math.cos(car.yaw);
      pose.rotation.y = car.yaw;
      for (let j=-1; j<=1; j+=2) {
        const z = j*(bus ? 2.49 : car.group.userData.trafficRole==='taxi' ? 2.24 : 2.11);
        pose.position.set(car.pos.x+side*cos+z*sin,car.pos.y+(bus ? .76 : .62),car.pos.z-side*sin+z*cos);
        pose.updateMatrix(); lamps.setMatrixAt(lamps.count++,pose.matrix);
      }
    }
    lamps.visible = lamps.count>0;
    if (lamps.visible) lamps.instanceMatrix.needsUpdate=true;
  };
}
