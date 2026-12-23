// Owns map interactions and the active route, including guidance and rerouting.
import * as THREE from 'three';
import { MapView } from './map-view.js';
import { buildNavGraph, findRoute, NavGuide } from './nav.js';

const $ = (id) => document.getElementById(id);

export class GameNavigation {
  constructor(game) {
    this.game = game;
    this.mmZooms = [
      { label: '自动', range: 245, auto: true },
      { label: '200 m', range: 200 },
      { label: '600 m', range: 600 },
      { label: '全图', range: 0 },
    ];
    this.mmZoomIdx = 0;
    this.mapView = new MapView(game.world, game.track, $('minimap'), $('bigMapCanvas'));
    this.mapView.events = game.events.map(e => ({ ...e, mapColor: `#${e.color.toString(16).padStart(6, '0')}` }));
    this.mapView.landmarks = game.landmarks;
    this.navGraph = buildNavGraph(game.world, game.track, id => game.discovered.includes(id));
    this.navGuide = new NavGuide(game.track.gatesGroup.parent);
    this.nav = null;
  }

  drawMinimap() { this.mapView.drawMini(this.game); }

  openBigMap() {
    const g = this.game;
    if (!['running', 'countdown', 'paused'].includes(g.state) || $('bigMap').style.display !== 'none') return;
    this._mapFocus = document.activeElement;
    if (g.state !== 'paused') {
      this._stateBeforeMap = g.state;
      g.state = 'paused';
    }
    $('bigMap').style.display = 'flex';
    this.bigPick = null;
    $('btn-nav-go').disabled = true;
    $('btn-teleport').style.display = 'none';
    $('bm-hint').textContent = `地标 ${g.discovered.length}/${g.landmarks.length} · 点选导航，已发现地标可传送。${g.discovered.includes('valley_relay') ? '' : '线索：落霞河谷过桥后，留意成对的反光桩。'}`;
    $('btn-nav-cancel-route').style.display = this.nav ? '' : 'none';
    this.drawBigMap();
    $('btn-bigmap-close').focus({ preventScroll: true });
    g.audio.setSpeed(0, false);
    g.audio.beep(520, 0.1, 0.15);
  }

  closeBigMap() {
    const g = this.game;
    if ($('bigMap').style.display === 'none') return;
    $('bigMap').style.display = 'none';
    if (this._stateBeforeMap && g.state === 'paused') g.state = this._stateBeforeMap;
    this._stateBeforeMap = null;
    this._mapFocus?.focus({ preventScroll: true });
    this._mapFocus = null;
  }

  setMapPick(x, z, name, landmarkId = null) {
    const g = this.game;
    this.bigPick = { x, z, name, landmarkId };
    $('btn-nav-go').disabled = false;
    // P16.1：选中地标 → 显示「传送到此」；仅漫游 + 已发现 时可用
    const found = !!landmarkId && g.discovered.includes(landmarkId);
    const canTeleport = found && g.mode === 'free';
    $('btn-teleport').style.display = landmarkId ? '' : 'none';
    $('btn-teleport').disabled = !canTeleport;
    $('btn-teleport').textContent = !found ? '尚未发现' : (canTeleport ? '传送到此' : '比赛中无法传送');
    $('bm-hint').textContent = `目的地：${name}${landmarkId && !canTeleport ? (found ? '（比赛结束后可传送）' : '（驶近后解锁传送）') : ''}`;
    this.drawBigMap();
    g.audio.beep(700, 0.08, 0.12);
  }

  pickBigMap(ev) {
    const g = this.game;
    const cv = $('bigMapCanvas');
    const r = cv.getBoundingClientRect();
    const size = cv.clientWidth;
    const mx = (ev.clientX - r.left - cv.clientLeft) * cv.width / size;
    const my = (ev.clientY - r.top - cv.clientTop) * cv.height / size;
    const candidates = g.events.map(e => ({ name: e.name, target: e.pos }));
    for (const region of g.world.guide) if (region.target) candidates.push(region);
    let best = null, distance = 11;
    for (const candidate of candidates) {
      const { x, z } = candidate.target;
      const [sx, sy] = this.mapView.project(x, z);
      const d = Math.hypot(sx - mx, sy - my) * size / cv.width;
      if (d < distance) { best = candidate; distance = d; }
    }
    // P16.1：已发现地标优先匹配（阈值更小，避免与附近赛事重叠时抢焦点）
    let landmark = null;
    for (const lm of g.landmarks) {
      if (!g.discovered.includes(lm.id)) continue;
      const [sx, sy] = this.mapView.project(lm.x, lm.z);
      const d = Math.hypot(sx - mx, sy - my) * size / cv.width;
      if (d < 9 && d <= distance) { landmark = lm; distance = d; }
    }
    const [wx, wz] = this.mapView.unproject(mx, my);
    if (landmark) this.setMapPick(landmark.x, landmark.z, `📍 ${landmark.name}`, landmark.id);
    else this.setMapPick(best?.target.x ?? wx, best?.target.z ?? wz, best?.name ?? '自定义目的地');
  }

  drawBigMap() { this.mapView.drawBig(this.game); }

  setNavDest(pos, name) {
    const g = this.game;
    this.closeBigMap();
    this.computeRoute(pos, name);
    if (!this.nav) return;
    g.toast(`🧭 导航：${name}`, 2200);
    $('nav-box').style.display = 'block';
    g.audio.beep(760, 0.12, 0.2);
  }

  computeRoute(pos, name) {
    const g = this.game;
    const res = findRoute(this.navGraph, g.player.pos.x, g.player.pos.z, pos.x, pos.z);
    const full = [new THREE.Vector3(g.player.pos.x, 0, g.player.pos.z)];
    let fallback = false, hops = 0;
    if (res) {
      for (const p of res.pts) {
        const v = new THREE.Vector3(p.x, p.y, p.z);
        v.w = p.w;
        full.push(v);
      }
      hops = res.hops || 0;
    } else {
      // 目的地离任何路网节点都太远（>40m，如空地/野地深处）：直线引导兜底
      full.push(new THREE.Vector3(pos.x, 0, pos.z));
      fallback = true;
    }
    full.push(new THREE.Vector3(pos.x, pos.y || 0, pos.z));
    // 累计里程表（剩余距离用）
    const cum = [0];
    for (let i = 1; i < full.length; i++) {
      cum.push(cum[i - 1] + Math.hypot(full[i].x - full[i - 1].x, full[i].z - full[i - 1].z));
    }
    this.nav = { name, dest: new THREE.Vector3(pos.x, pos.y || 0, pos.z), pts: full, cum, cursor: 0, rerouteT: 0, fallback, hops };
    if (fallback) this.navGuide.clear();
    else this.navGuide.setRoute(full.slice(1, -1), new THREE.Vector3(pos.x, g.heightAt(pos), pos.z));
  }

  clearNav() {
    this.nav = null;
    this.navGuide.clear();
    $('nav-box').style.display = 'none';
  }

  navTick(dt) {
    const g = this.game;
    const nv = this.nav;
    if (!nv) return;
    const box = $('nav-box');
    if (g.mode !== 'free' || g.state !== 'running') {
      this.navGuide.group.visible = false;
      box.style.display = 'none';
      return;
    }
    this.navGuide.group.visible = !nv.fallback;
    if (!nv.fallback) this.navGuide.update(dt);
    box.style.display = 'block';

    const p = g.player.pos;
    // 最近路径段（游标窗口搜索防高速跳变）
    let best = Infinity, bi = nv.cursor, bt = 0;
    const lo = Math.max(0, nv.cursor - 40), hi = Math.min(nv.pts.length - 1, nv.cursor + 40);
    for (let k = lo; k < hi; k++) {
      const a = nv.pts[k], b = nv.pts[k + 1];
      const dx = b.x - a.x, dz = b.z - a.z;
      const l2 = dx * dx + dz * dz || 1;
      let t = ((p.x - a.x) * dx + (p.z - a.z) * dz) / l2;
      t = Math.max(0, Math.min(1, t));
      const d = Math.hypot(p.x - (a.x + dx * t), p.z - (a.z + dz * t));
      if (d < best) { best = d; bi = k; bt = t; }
    }
    nv.cursor = bi;
    // 偏航 >45m 持续 1.2s → 就近重算；路网不通则保持直线兜底
    if (best > 45) {
      nv.rerouteT += dt;
      if (nv.rerouteT > 1.2) {
        nv.rerouteT = 0;
        const old = nv;
        this.computeRoute(nv.dest, nv.name);
        if (this.nav && !this.nav.fallback) g.toast('🧭 已重新规划路线', 1600);
        else if (!this.nav) this.nav = old;
      }
    } else nv.rerouteT = 0;
    // 剩余距离 = 全程 − 已走（游标段投影进度）+ 到路径的横向残差
    const segLen = nv.cum[bi + 1] - nv.cum[bi];
    const remain = nv.cum[nv.cum.length - 1] - (nv.cum[bi] + segLen * bt) + best;
    $('nav-val').textContent = `${Math.max(0, Math.round(remain))} m${nv.fallback ? ' ·直线' : (nv.hops ? ' ·含越野' : '')}`;
    // 到达判定
    if (Math.hypot(p.x - nv.dest.x, p.z - nv.dest.z) < 20) {
      const name = nv.name;
      this.clearNav();
      g.toast(`🧭 已到达：${name}`, 2500);
    }
  }

  teleportTo(id) {
    const g = this.game;
    if (!['running', 'paused'].includes(g.state) || g.mode !== 'free') { g.toast('比赛中无法传送'); return false; }
    const lm = g.landmarks.find((l) => l.id === id);
    if (!lm || !g.discovered.includes(id)) { g.toast('尚未发现该地标'); return false; }
    // 落点：回到地标最近的路面上（landmark 记录了 yaw 与 offset，沿法线反向回退到路中心）
    const back = lm.offset ?? 9;
    const p = g.player;
    // lm.yaw 是道路切线方向；法线 = (tan.z, -tan.x) = (cos yaw, -sin yaw)
    const tanX = Math.sin(lm.yaw), tanZ = Math.cos(lm.yaw);
    // 找最近路面点：沿法线两侧试，取 surfaceAt 非 null 的
    let dest = null;
    for (const side of [-1, 1]) for (const d of [back, back - 3, back + 3, back - 6]) {
      const x = lm.x + tanZ * side * d, z = lm.z - tanX * side * d;
      if (g.world.surfaceAt({ x, z })) { dest = { x, z }; break; }
    }
    if (!dest) dest = { x: lm.x, z: lm.z };
    dest.y = g.heightAt(dest);
    g.roam.reset();
    p.reset(dest, lm.yaw);
    g.waterT = 0; g._wasInWater = false;
    g.lastRoadPos.copy(p.pos);
    if (this.nav) this.clearNav();
    this.drawMinimap();
    g.toast(`🧭 已传送到「${lm.name}」`, 2200);
    return true;
  }

  bindUI() {
    const g = this.game;
    const mm = $('btn-minimap');
    let press = null, startX, startY, skipClick = false;
    const cancelPress = () => { clearTimeout(press); press = null; };
    mm.addEventListener('pointerdown', e => {
      if (!e.isPrimary || e.button !== 0) return;
      skipClick = false; startX = e.clientX; startY = e.clientY;
      cancelPress();
      press = setTimeout(() => { skipClick = true; this.openBigMap(); }, 450);
    });
    mm.addEventListener('pointermove', e => {
      if (press !== null && Math.hypot(e.clientX - startX, e.clientY - startY) > 10) {
        skipClick = true; cancelPress();
      }
    });
    for (const event of ['pointerup', 'pointercancel', 'pointerleave']) mm.addEventListener(event, cancelPress);
    mm.addEventListener('contextmenu', e => e.preventDefault());
    mm.onclick = e => {
      if (skipClick && e.detail) { skipClick = false; return; }
      this.mmZoomIdx = (this.mmZoomIdx + 1) % this.mmZooms.length;
      mm.setAttribute('aria-label', `小地图：${this.mmZooms[this.mmZoomIdx].label}，点按切换范围`);
      this.mapView.lastMini = -Infinity;
      this.drawMinimap();
      g.audio.beep(660, 0.08, 0.1);
    };
    $('btn-open-map').onclick = () => this.openBigMap();
    for (const region of g.world.guide) if (region.target) {
      const button = document.createElement('button');
      button.textContent = region.name;
      button.onclick = () => this.setMapPick(region.target.x, region.target.z, region.name);
      $('bm-regions').appendChild(button);
    }
    $('bigMapCanvas').addEventListener('pointerdown', e => { if (e.isPrimary && e.button === 0) this.pickBigMap(e); });
    $('btn-nav-go').onclick = () => {
      if (!this.bigPick) return;
      this.setNavDest(
        new THREE.Vector3(this.bigPick.x, 0, this.bigPick.z),
        this.bigPick.name
      );
    };
    $('btn-bigmap-close').onclick = () => this.closeBigMap();
    // P16.1 传送：关闭地图后执行（teleportTo 内部会校验模式/状态）
    $('btn-teleport').onclick = () => {
      const id = this.bigPick?.landmarkId;
      if (!id) return;
      this.closeBigMap();
      this.teleportTo(id);
    };
    $('btn-nav-cancel-route').onclick = () => {
      this.clearNav();
      this.closeBigMap();
      g.toast('🧭 已取消导航', 1600);
    };
  }
}
