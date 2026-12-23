import { Vector3 } from 'three';
import { roamText as text } from './strings.js';

const rules = {
  distance: { seconds: 20, reward: 12 },
  speed: { seconds: 18, reward: 10 },
  rival: { seconds: 15, reward: 15 },
};

// Invitations and timers belong to the current drive, never to a save slot.
export function createRoamChallenges(game, random = Math.random) {
  const el = id => document.getElementById(id);
  const panel = el('roam-card'), title = el('roam-title'), status = el('roam-status');
  const accept = el('roam-accept'), dismiss = el('roam-dismiss'), marker = el('roam-target');
  const p = game.player, point = new Vector3();
  accept.firstChild.textContent = `${text.accept} `;
  let phase, kind, rival, left, progress, cooldown, gap, offTime, hit, displayIn;
  const driving = () => game.mode === 'free' && game.state === 'running';
  function reset() {
    phase = 'idle'; rival = null; kind = null;
    cooldown = null;
    panel.hidden = marker.hidden = true;
  }
  reset();
  function end(message) {
    reset();
    cooldown = 30 + random()*20;
    if (message) game.toast(message, 2200);
  }
  function win() {
    const reward = rules[kind].reward;
    end(text.won(text[kind], reward));
    game.credits += reward;
    game.save();
  }
  // Signed gap on the opponent's heading. Ignore oncoming, turning and stacked roads.
  function separation(car) {
    if (car.turn || Math.abs(car.pos.y-p.pos.y)>2.5 || Math.cos(car.yaw-p.yaw)<.8) return NaN;
    const x = car.pos.x-p.pos.x, z = car.pos.z-p.pos.z;
    const s = Math.sin(car.yaw), c = Math.cos(car.yaw);
    if (Math.abs(x*c-z*s)>7) return NaN;
    return x*s+z*c;
  }
  function findRival() {
    let nearest = 65, candidate = null;
    for (const fleet of [game.traffic,game.ais]) for (const car of fleet) {
      if (car.speed < 5 || car.speed > p.speed+6) continue;
      const d = separation(car);
      if (d>=20 && d<nearest) { nearest = d; candidate = car; }
    }
    return candidate;
  }
  function render() {
    const offer = phase === 'offer';
    const detail = offer ? text[kind+'Goal'] : kind === 'distance' ? `${Math.floor(progress)} / 400 m`
      : kind === 'speed' ? `≥ 90 km/h · ${progress.toFixed(1)} / 6 s` : text.gap(Math.ceil(gap));
    status.textContent = offer ? `${detail} · ${text.invite(Math.ceil(left))}` : `${detail} · ${Math.ceil(left)} s`;
    displayIn = .1;
  }
  function invite() {
    rival = findRival();
    kind = rival ? 'rival' : random()<.5 ? 'distance' : 'speed';
    phase = 'offer'; left = rival ? 5 : 8;
    title.textContent = `${text[kind]}  ·  +${rules[kind].reward} 💎`;
    accept.hidden = panel.hidden = false;
    dismiss.textContent = text.skip;
    render();
  }
  function join() {
    if (!driving() || phase !== 'offer' || game.promptEvent) return;
    if (rival) {
      gap = separation(rival);
      if (!(gap > 5)) return end(text.lost);
    }
    phase = 'active'; left = rules[kind].seconds;
    progress = offTime = 0; hit = false;
    accept.hidden = true;
    dismiss.textContent = text.cancel;
    render();
  }
  function skip() { if (driving() && phase !== 'idle') end(); }
  accept.onclick = join;
  dismiss.onclick = skip;
  function update(dt, metres, recovered) {
    if (!driving() || game.slotId < 0) return;
    if (recovered || game.promptEvent) {
      if (phase !== 'idle') end();
      return;
    }
    if (phase === 'idle') {
      if (p.offroad || p.speed < 8) return;
      cooldown ??= 12 + random()*10;
      cooldown -= dt;
      if (cooldown <= 0) invite();
      return;
    }
    const step = Math.min(left,dt);
    left -= step;
    if (phase === 'offer') {
      if (left<=0 || (rival && !(separation(rival)>5))) return end();
    } else {
      const onRoad = !p.offroad && p.speed>0;
      offTime = p.offroad ? offTime+step : 0;
      if (offTime>.75) return end(text.offroad);
      if (kind === 'distance') {
        if (onRoad && dt>0) progress += Math.min(metres/dt, p.speed, 80)*step;
        if (progress>=400) return win();
      } else if (kind === 'speed') {
        progress = onRoad && p.speed>=25 ? progress+step : 0;
        if (progress>=6-1e-8) return win();
      } else {
        if (hit) return end(text.hit);
        const next = separation(rival);
        if (!onRoad || !Number.isFinite(next) || next>100 || Math.abs(next-gap)>100*dt+1) return end(text.lost);
        if (next<=-5) {
          if (p.speed>rival.speed && (gap+5)*dt <= (gap-next)*step) return win();
          return end(text.lost);
        }
        gap = next;
      }
      if (left<=0) return end(text.timeout);
    }
    displayIn -= dt;
    if (displayIn<=0) render();
  }
  function project(camera) {
    if (!rival || !driving()) { if (!marker.hidden) marker.hidden = true; return; }
    point.copy(rival.pos); point.y += 2.7;
    camera.updateMatrixWorld(); point.project(camera);
    marker.hidden = Math.abs(point.x)>.96 || Math.abs(point.y)>.95 || Math.abs(point.z)>1;
    if (!marker.hidden) {
      marker.style.left = `${50*(1+point.x)}%`;
      marker.style.top = `${50*(1-point.y)}%`;
    }
  }
  return { reset, update, project, join, skip, collision() { hit = true; },
    get phase() { return phase; }, get kind() { return kind; }, get left() { return left; } };
}
