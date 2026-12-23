// game.js — game lifecycle, shared world simulation, persistence and frame ordering.
import * as THREE from 'three';
import { clearTouchSteering } from './input.js';
import { createRoamChallenges } from './roam-challenges.js';
import { RaceSession } from './race-session.js';
import { GameNavigation } from './game-navigation.js';
import { ODO_STEP, ODO_REWARD, ODO_MIN_SPEED, ODO_FRAME_CAP } from './economy.js';
import { trafficTargets } from './traffic.js';
import { createTrickTracker } from './tricks.js';
import { renderHud } from './hud.js';
import { ACHIEVEMENTS, applyDaily, dailyGoals, dailyState, localDay } from './progression.js';
import { DECALS } from './decals.js';

const $ = (id) => document.getElementById(id);

export class Game {
  constructor({ track, player, ais, dust, skids, smoke, spray, audio, world, traffic, trafficVisuals = null, getTemplate = null, landmarks = [], trickSpots = [] }) {
    this.track = track; this.player = player; this.ais = ais;
    this.dust = dust; this.skids = skids; this.smoke = smoke; this.spray = spray; this.sprayCarry = 0; this.audio = audio;
    this.solidBoxes = world.relayCollider ? [...world.bldColliders, world.relayCollider] : world.bldColliders;
    this.world = world; this.traffic = traffic;
    this.trafficVisuals = trafficVisuals; // P15：比赛 AI 按赛事选车（可选，测试直开时为 null）
    this.getTemplate = getTemplate;       // 车模模板读取（来自 model-queue）
    this.landmarks = landmarks;           // P16.1 地标（含 id/name/pos/radius/reward）
    this.discovered = [];                 // 已发现地标 id（存档字段 discovered）
    this.trickSpots = trickSpots;         // P16.2 微玩法点位
    this.tricks = { speedcam: {}, drift: {}, jump: {} }; // 存档字段 tricks：{kind: {id: best}}
    this.trickTracker = createTrickTracker(trickSpots, (r) => this.onTrickResult(r));
    this.moveFrom = new THREE.Vector3();
    this.moveTo = new THREE.Vector3();
    this.lastRecoverAt = -Infinity;
    this.lastRoadPos = track.startPos.clone(); // 落水拖回的兜底点（起点格）
    this.mode = 'free';
    this.state = 'menu';           // menu | countdown | running | paused | finished
    this.elapsed = 0;
    this.crashShake = 0; // 碰撞震屏强度（随时间衰减）

    // ---- v2.32 存档 / 积分经济（槽位由 main.js attachSave 注入）----
    this.slotId = -1;            // 当前存档槽位（-1 = 未挂存档，测试直开兼容）
    this.saveMgr = null;         // SaveManager 引用
    this.carId = 'ferrari';
    this.owned = ['ferrari'];
    this.paint = {};
    this.achievements = [];
    this.speedStars = {};
    this.rainWin = false;
    this.daily = null;
    this.decals = {};
    this.decalOwned = [];
    this.progressionCheck = 0;
    this.credits = 0;
    this.odoTotal = 0;           // 累计里程 m
    this.odoCarry = 0;           // <1000m 零头
    this.summitSplits = null;
    this.bests = null;           // 槽位纪录表（null 时回退全局 rg_best_*）
    this.raceLog = {};
    this.playMs = 0;
    this._sessionStart = Date.now();
    this._autosaveT = 0;         // 自由漫游 60s 定时存档
    this._savedPos = null;       // 比赛中不覆盖存档位置（读档点兜底）
    this.roam = createRoamChallenges(this);
    this.race = new RaceSession(this);
    this.navigation = new GameNavigation(this);
    this.bindUI();
  }

  // Stable Game facade for the entrypoint, map rendering and browser diagnostics.
  get lap() { return this.race.lap; }
  set lap(value) { this.race.lap = value; }
  get nextGate() { return this.race.nextGate; }
  set nextGate(value) { this.race.nextGate = value; }
  get countdown() { return this.race.countdown; }
  set countdown(value) { this.race.countdown = value; }
  get sprint() { return this.race.sprint; }
  get events() { return this.race.events; }
  get sprintDefs() { return this.race.sprintDefs; }
  get promptEvent() { return this.race.promptEvent; }
  get rings() { return this.race.rings; }
  get ringGroup() { return this.race.ringGroup; }
  get program() { return this.race.program; }
  get collected() { return this.race.collected; }
  set collected(value) { this.race.collected = value; }
  get dragGate() { return this.race.dragGate; }
  get topSpeed() { return this.race.topSpeed; }
  set topSpeed(value) { this.race.topSpeed = value; }
  get rank() { return this.race.rank; }
  set rank(value) { this.race.rank = value; }
  get raceProgress() { return this.race.raceProgress; }
  set raceProgress(value) { this.race.raceProgress = value; }
  startMode(mode, ev = null) { this.roam.reset(); return this.race.startMode(mode, ev); }
  setPromptEvent(ev) { return this.race.setPromptEvent(ev); }
  dismissPrompt() { return this.race.dismissPrompt(); }
  getBest(key) { return this.race.getBest(key); }
  setBest(key, t) { return this.race.setBest(key, t); }
  acceptEvent() { return this.race.acceptEvent(); }
  returnToFree() { return this.race.returnToFree(); }
  finish() { return this.race.finish(); }

  get mmZooms() { return this.navigation.mmZooms; }
  get mmZoomIdx() { return this.navigation.mmZoomIdx; }
  set mmZoomIdx(value) { this.navigation.mmZoomIdx = value; }
  get mapView() { return this.navigation.mapView; }
  get navGraph() { return this.navigation.navGraph; }
  get navGuide() { return this.navigation.navGuide; }
  get nav() { return this.navigation.nav; }
  set nav(value) { this.navigation.nav = value; }
  get bigPick() { return this.navigation.bigPick; }
  set bigPick(value) { this.navigation.bigPick = value; }
  drawMinimap() { return this.navigation.drawMinimap(); }
  drawBigMap() { return this.navigation.drawBigMap(); }
  openBigMap() { clearTouchSteering(); return this.navigation.openBigMap(); }
  closeBigMap() { return this.navigation.closeBigMap(); }
  clearNav() { return this.navigation.clearNav(); }
  computeRoute(pos, name) { return this.navigation.computeRoute(pos, name); }
  setNavDest(pos, name) { return this.navigation.setNavDest(pos, name); }
  setMapPick(x, z, name, landmarkId = null) { return this.navigation.setMapPick(x, z, name, landmarkId); }
  pickBigMap(ev) { return this.navigation.pickBigMap(ev); }
  navTick(dt) { return this.navigation.navTick(dt); }
  teleportTo(id) { return this.navigation.teleportTo(id); }

  heightAt(pos) {
    const height = this.world.heightAt(pos);
    return this.track.onStrip(pos.x, pos.z) ? Math.max(0.02, height) : height;
  }

  recoverToRoad() {
    if (!['running', 'paused', 'countdown'].includes(this.state)) return false;
    if (this.mode !== 'free') { this.toast('比赛中无法复位'); return false; }
    const now = performance.now();
    if (now - this.lastRecoverAt < 3000) { this.toast('复位冷却中'); return false; }
    const p = this.player;
    const dest = this.moveTo.copy(this.lastRoadPos);
    const dx = dest.x - p.pos.x, dz = dest.z - p.pos.z;
    dest.y = this.heightAt(dest);
    p.reset(dest, Math.hypot(dx, dz) > .01 ? Math.atan2(dx, dz) : p.yaw);
    this.waterT = 0;
    this._wasInWater = false;
    this.roam.reset();
    this.lastRecoverAt = now;
    this.drawMinimap();
    this.toast('🧭 已回到最近路面');
    return true;
  }

  syncPowertrain() {
    const { powertrain, topSpeed } = this.player.spec;
    this.audio.setPowertrain(powertrain, topSpeed);
  }

  toMenu() {
    this.roam.reset();
    this.save(); // v2.32：回主菜单 = 存档触发点 4
    this.state = 'menu';
    this._stateBeforePause = null;
    this._savedPos = this.mode === 'free' && this.slotId >= 0
      ? { x: this.player.pos.x, z: this.player.pos.z, yaw: this.player.yaw }
      : this._savedPos; // 记住漫游位置供存档兜底（比赛中不动）
    $('pauseMenu').style.display = 'none'; // 暂停菜单兜底隐藏
    $('menu').style.display = 'flex';
    $('result').style.display = 'none';
    $('hud').style.display = 'none';
    $('controls').style.display = 'none';
    clearTouchSteering();
    this.race.resetForMenu();
    for (const ai of this.ais) { ai.group.visible = false; }
  }

  togglePause() {
    if ($('bigMap').style.display !== 'none') { this.closeBigMap(); return; }
    if (this.state === 'running' || this.state === 'countdown') {
      // Capture the driving pose before the garage can move the car to its turntable.
      if (this.mode === 'free' && this.state === 'running' && this.slotId >= 0) this.save();
      this._stateBeforePause = this.state; // 保存暂停前状态（倒计时中暂停 → 回到倒计时）
      this.state = 'paused';
      clearTouchSteering();
      this.toast('⏸ 已暂停', 1500);
      $('pauseMenu').style.display = 'flex'; // v2.19.2：暂停菜单（回到游戏 / 返回主界面）
      this.audio.setSpeed(0, false);
    } else if (this.state === 'paused') {
      // 恢复暂停前的状态（倒计时中暂停 → 回到倒计时，不跳秒）
      $('pauseMenu').style.display = 'none';
      this.state = this._stateBeforePause || 'running';
      this._stateBeforePause = null;
      $('toast').style.display = 'none';
    }
  }

  toast(msg, dur = 1500) {
    const t = $('toast');
    t.textContent = msg;
    t.style.display = 'block';
    clearTimeout(this._tt);
    if (dur < 99999) this._tt = setTimeout(() => { t.style.display = 'none'; }, dur);
  }

  // ---- v2.33 碰撞体系 ----
  // 车身双圆采样：前/后轴各一个碰撞圆（车长 4.5m，单圆会把侧面碰撞判得太晚太深）
  static carCircles(pos, yaw, r = 1.05, off = 1.25) {
    const cx = Math.sin(yaw), cz = Math.cos(yaw);
    return [
      { x: pos.x + cx * off, z: pos.z + cz * off, r },
      { x: pos.x - cx * off, z: pos.z - cz * off, r },
    ];
  }

  // 玩家 × AI：双圆检测，最深穿透对响应。
  // 玩家：法向反弹（相对速度弹性 0.35）+ 位置分离 + 横摆扰动；AI 只减速，不修改已完成的进度
  carVsCar(player, ai, withSound) {
    const pc = Game.carCircles(player.pos, player.yaw);
    const ac = Game.carCircles(ai.pos, ai.yaw);
    let deepest = null;
    for (const a of pc) {
      for (const b of ac) {
        const dx = a.x - b.x, dz = a.z - b.z;
        const d = Math.hypot(dx, dz), rr = a.r + b.r;
        if (d < rr && d > 0.001) {
          const pen = rr - d;
          if (!deepest || pen > deepest.pen) deepest = { pen, nx: dx / d, nz: dz / d, cx: (a.x + b.x) / 2, cz: (a.z + b.z) / 2 };
        }
      }
    }
    if (!deepest) return;
    this.roam.collision();
    const { pen, nx, nz, cx, cz } = deepest;
    // 分离：玩家位置推开全部穿透量（AI 的位置由路线派生）
    player.pos.x += nx * pen;
    player.pos.z += nz * pen;
    // 法向弹性反弹（e=0.35）：按速度矢量在碰撞法线上的投影算——
    // 正撞掉速多、侧面擦蹭几乎不掉速（vN/v 比例即对齐度）
    const vy = player.travelYaw ?? player.yaw;
    const fX = Math.sin(vy), fZ = Math.cos(vy);
    const vn = player.speed * (fX * nx + fZ * nz); // 玩家沿外法线的速度分量
    const vnAbs = Math.abs(vn);
    const aiNormal = ai.speed * (Math.sin(ai.yaw) * nx + Math.cos(ai.yaw) * nz);
    if (vn - aiNormal < -0.5 && vnAbs > 0.5 && Math.abs(player.speed) > 1) {
      const ratio = Math.min(1, vnAbs / Math.abs(player.speed)); // 撞击对齐度
      player.speed *= Math.sqrt(Math.max(0.08, 1 - 0.88 * ratio * ratio)); // e=0.35 反弹
      // 横摆扰动：撞击点在车身的横向力臂决定车头被带偏的方向
      const lat = (cx - player.pos.x) * Math.cos(player.yaw) - (cz - player.pos.z) * Math.sin(player.yaw);
      player.driftYaw += Math.sign(lat || 1) * Math.min(0.3, ratio * 0.35);
      if (ai.speed != null) ai.speed *= 0.72;
      if (withSound) {
        const impact = Math.min(1, vnAbs / 22);
        if (impact > 0.08) {
          this.crashShake = Math.max(this.crashShake, 0.3 + impact * 0.5);
          this.audio.crash(impact);
        }
      }
    }
  }

  // 玩家 × 建筑群：双圆 × AABB，推出 + 法向反弹 + 音效/震屏
  carVsBuildings() {
    const cols = this.solidBoxes;
    if (!cols || !cols.length) return;
    const p = this.player;
    const pc = Game.carCircles(p.pos, p.yaw);
    for (const b of cols) {
      for (const c of pc) {
        // 粗筛：圆心离 AABB 外扩圆太远直接跳过
        const rx = c.x - b.x, rz = c.z - b.z;
        if (rx * rx + rz * rz > (b.hw + b.hd + c.r) * (b.hw + b.hd + c.r)) continue;
        // 最近点
        const qx = Math.max(b.x - b.hw, Math.min(c.x, b.x + b.hw));
        const qz = Math.max(b.z - b.hd, Math.min(c.z, b.z + b.hd));
        let dx = c.x - qx, dz = c.z - qz;
        let d = Math.hypot(dx, dz);
        if (d >= c.r) continue;
        this.roam.collision();
        if (d < 0.001) { // 圆心在楼内：沿最浅轴推出
          const px = b.hw + c.r - Math.abs(rx), pz = b.hd + c.r - Math.abs(rz);
          if (px < pz) { dx = Math.sign(rx) || 1; dz = 0; d = 0.001; }
          else { dx = 0; dz = Math.sign(rz) || 1; d = 0.001; }
          const push = Math.min(px, pz);
          p.pos.x += dx * push; p.pos.z += dz * push;
        } else {
          dx /= d; dz /= d;
          p.pos.x += dx * (c.r - d);
          p.pos.z += dz * (c.r - d);
        }
        // 法向速度反弹：法线从楼指向车外，速度朝楼 = nDotF < 0
        // 正撞（|-nDotF|≈1）几乎撞停 ×0.15，斜擦（≈0.2）×0.83 滑过
        const sinY = Math.sin(p.yaw), cosY = Math.cos(p.yaw);
        const nDotF = dx * sinY + dz * cosY;
        if (nDotF < -0.05) { // 正在撞向楼
          const align = -nDotF;                     // 撞击对齐度 0~1
          const vn = Math.abs(p.speed) * align;     // 法向撞击速度
          p.speed *= 1 - align * 0.85;
          p.driftYaw += (Math.random() - 0.5) * align * 0.3;
          if (vn > 3) {
            this.crashShake = Math.max(this.crashShake, Math.min(0.85, 0.25 + vn / 30));
            this.audio.crash(Math.min(1, vn / 25));
          }
        }
      }
    }
  }

  // ---- v2.32 存档 / 积分 / 车库 ----
  // 纪录读写：有槽位走槽位表，否则回退全局 rg_best_*（测试直开模式兼容）
  owns(id) { return this.owned.includes(id); }
  buy(spec) {
    if (this.owns(spec.id) || this.credits < spec.price) return false;
    this.credits -= spec.price;
    this.owned.push(spec.id);
    this.updateProgression();
    this.save();
    return true;
  }
  // main.js 读档后注入：槽位数据 → 游戏状态
  attachSave(slotId, data, saveMgr) {
    this.roam.reset();
    if (this.nav) this.navigation.clearNav();
    this.slotId = slotId;
    this.saveMgr = saveMgr || this.saveMgr;
    this.carId = data.car;
    this.owned = data.owned.slice();
    this.paint = { ...data.paint };
    this.achievements = [...(data.achievements ?? [])];
    this.speedStars = { ...data.speedStars };
    this.rainWin = data.rainWin === true;
    this.daily = dailyState(data.daily);
    this.decals = { ...data.decals };
    this.decalOwned = [...(data.decalOwned ?? [])];
    this.progressionCheck = 0;
    this.credits = data.credits;
    this.odoTotal = data.odoTotal;
    this.odoCarry = data.odoCarry;
    this.bests = { ...data.bests };
    this.summitSplits = data.summitSplits?.slice() ?? null;
    this.raceLog = { ...data.raceLog };
    this.playMs = data.playMs;
    this._sessionStart = Date.now();
    this._savedPos = data.pos;
    this.discovered = Array.isArray(data.discovered) ? data.discovered.filter((id) => this.landmarks.some((l) => l.id === id)) : [];
    const t = data.tricks || {};
    this.tricks = { speedcam: { ...(t.speedcam || {}) }, drift: { ...(t.drift || {}) }, jump: { ...(t.jump || {}) } };
  }
  buyDecal(id) {
    const decal = DECALS.find((item) => item.id === id);
    if (!decal || this.slotId < 0 || this.decalOwned.includes(id) || this.credits < decal.price) return false;
    this.credits -= decal.price;
    this.decalOwned.push(id);
    this.save();
    return true;
  }

  updateProgression(event = {}, day = localDay(), silent = false) {
    if (this.slotId < 0) return 0;
    const daily = applyDaily(this.daily, event, day);
    this.daily = daily.state;
    const unlocked = [];
    let reward = daily.reward;
    for (const a of ACHIEVEMENTS) {
      if (!this.achievements.includes(a.id) && a.met(this)) {
        this.achievements.push(a.id);
        unlocked.push(a.label);
        reward += a.reward;
      }
    }
    if (reward) {
      this.credits += reward;
      if (!silent) this.toast(`${unlocked.length ? `🏅 ${unlocked.join(' / ')}` : '📅 每日挑战完成'} · 💎 +${reward}`, 3400);
    }
    return reward;
  }

  progressionStatus(day = localDay()) {
    const daily = dailyState(this.daily, day);
    return { day, daily: dailyGoals(day).map((goal) => ({ ...goal, value: daily.values[goal.id] ?? 0,
      done: daily.claimed.includes(goal.id) })), achievements: ACHIEVEMENTS.map(({ id, label, reward }) =>
      ({ label, reward, done: this.achievements.includes(id) })) };
  }

  // P16.2 微玩法结算：toast + 首破星级给积分 + 存档
  onTrickResult(r) {
    if (r.reward > 0) this.credits += r.reward;
    const starStr = '★'.repeat(r.stars) + '☆'.repeat(3 - r.stars);
    const tag = r.kind === 'speedcam' ? '📸' : (r.kind === 'drift' ? '🌀' : '🚀');
    const line = `${tag} ${r.name}  ${r.value}${r.unit}  ${starStr}${r.isNew ? '  新纪录！' : ''}${r.reward ? `  💎 +${r.reward}` : ''}`;
    this.toast(line, 3200);
    if (r.isNew) this.tricks[r.kind][r.id] = r.value;
    if (r.kind === 'speedcam' && r.stars) this.speedStars[r.id] = Math.max(r.stars, this.speedStars[r.id] ?? 0);
    const extra = r.stars ? this.updateProgression({ trick: 1, [r.kind]: 1 }) : 0;
    if (r.isNew || r.stars || extra) this.save();
  }
  checkTricks(dt) {
    if (this.mode !== 'free' || this.state !== 'running') return;
    this.trickTracker.check(dt, this.player, (p) => this.heightAt(p), this.tricks, this.player.spec.topSpeed);
  }
  // P16.1 地标发现：漫游中进入半径即触发（首达奖励进存档 discovered）
  checkLandmarks() {
    if (this.mode !== 'free' || this.state !== 'running') return;
    const p = this.player.pos;
    for (const lm of this.landmarks) {
      if (this.discovered.includes(lm.id)) continue;
      const dx = p.x - lm.x, dz = p.z - lm.z;
      if (dx * dx + dz * dz > lm.radius * lm.radius) continue;
      this.discovered.push(lm.id);
      this.credits += lm.reward;
      const unlock = this.world.roads.some(r => r.unlock === lm.id) ? ' · 支路已上图' : '';
      const bonus = this.updateProgression({}, undefined, true);
      const extra = bonus ? ` · 进度奖励 +${bonus}` : '';
      this.toast(`📍 发现「${lm.name}」 · 💎 +${lm.reward}${unlock}${extra}`, 3500);
      this.drawMinimap();
      this.save();
    }
  }
  // P16.1 快速传送：只到已发现地标；比赛/倒计时禁用；传送后车头朝向道路切线、速度 0
  // 写档（槽位未挂时静默跳过——测试直开模式）
  save() {
    if (this.progressionCheck > 0) {
      const distance = this.progressionCheck;
      this.progressionCheck = 0;
      this.updateProgression({ distance, 'long-drive': distance }, undefined, true);
    }
    if (this.slotId >= 0 && this.saveMgr) this.saveMgr.writeFromGame(this);
  }

  // ---- 主更新：返回相机抖动强度 ----
  update(dt, input) {
    if (this.state === 'menu' || this.state === 'paused' || this.state === 'finished') {
      this.audio.setSpeed(0, false);
      return 0;
    }

    if (this.state === 'countdown') {
      this.race.tickCountdown(dt);
      this.drawMinimap();
      return 0;
    }

    this.elapsed += dt;

    // 玩家物理（含桥面高度平滑过渡）
    const checkRace = this.race.usesGates || this.roam.phase === 'active';
    const previous = checkRace ? this.moveFrom.copy(this.player.pos) : null;
    const prevSpeed = this.player.speed;
    let recovered = false;
    const groundY = this.heightAt(this.player.pos);
    const res = this.player.update(dt, input, this.track, groundY);
    const driven = checkRace ? this.moveTo.copy(this.player.pos) : null;
    const driveSpeed = this.player.speed;

    // 落水处理（v2.12）：水面下强减速熄火，1.8s 后拖车拽回最近路面点
    {
      // v2.23.2 落水判定加"在路上豁免"：湖东野径贴岸段地形 -1.16（水面 -1.5 之上），
      // 车贴地形走到 -1.0 以下被误判落水 → 拖回 → 再上路 → 死循环（用户报"过不去"）。
      // 设计红线本就规定路永不沉水：offroad=false（在公路/野径/桥上）时低高度全是
      // 采样假阳性（贴岸坡带/桥下河床），只有真冲出路面才判落水。
      const inWater = this.player.pos.y < -1.0 && this.player.offroad;
      if (inWater) {
        const p = this.player;
        p.speed *= Math.max(0, 1 - 2.8 * dt); // 水阻：几秒内熄火
        p.pos.y += (groundY - p.pos.y) * Math.min(1, dt * 15); // 快速下沉（别再滑行）
        if (!this._wasInWater) { // 入水瞬间：水花 + 闷响
          for (let k = 0; k < 12; k++) {
            this.smoke.emit(
              p.pos.x + (Math.random() - 0.5) * 3,
              -0.9,
              p.pos.z + (Math.random() - 0.5) * 3
            );
          }
          this.audio.crash(0.5);
        }
        this.waterT = (this.waterT || 0) + dt;
        if (this.waterT > 1.8) {
          recovered = true;
          if (this.lastRoadPos) {
            p.pos.copy(this.lastRoadPos);
            p.pos.y = this.heightAt(p.pos);
          }
          p.speed = 0;
          p.hint = -1;
          this.toast('💦 落水！拖车已把你拽回路面', 2800);
          this.audio.beep(220, 0.3, 0.15);
          this.waterT = 0;
        }
      } else {
        this.waterT = 0;
        // 记录最近的安全路面点（世界路网或主赛道上都算，随时可回）
        if (this.player.pos.y > -0.5) {
          const p = this.player.pos;
          if (!this.player.offroad) {
            this.lastRoadPos.copy(p);
          }
        }
      }
      this._wasInWater = inWater;
    }
    this.updateWheelFeedback(dt, res);
    // 护栏剐蹭：震屏 + 碰撞音
    if (res.wallHit > 0) this.roam.collision();
    if (res.wallHit > 0.05) {
      this.crashShake = Math.max(this.crashShake, res.wallHit * 0.5);
      this.audio.crash(res.wallHit);
    }

    const wet = this.player.gripWet ? this.player.gripWet() : (this.player.wet || 0); // 雪天 NPC 也放慢
    const worldCars = this.mode === 'free' ? [...this.traffic, ...this.ais] : this.traffic;
    this.world.update(dt);
    if (this.mode === 'free' || this.mode === 'collect') {
      trafficTargets(worldCars, this.world.lights, this.world.signalAt, wet, dt, this.player);
      for (const car of worldCars) {
        car.updateTraffic(dt, car.route);
        if (Math.abs(car.pos.y - this.player.pos.y) < 2.5) this.carVsCar(this.player, car, true);
      }
    }
    this.race.updateOpponents(dt, wet);
    // ★ 建筑碰撞（v2.33）：城市楼群 AABB × 玩家双圆，推出 + 法向反弹 + 音效震屏
    this.carVsBuildings();
    if (!this.player.group.position.equals(this.player.pos)) this.player.syncMesh();
    // 撞击震屏衰减
    this.crashShake = Math.max(0, this.crashShake - dt * 1.6);

    this.checkLandmarks();
    this.checkTricks(dt);
    // ---- v2.32 里程积分（全模式，逐公里结算）+ 自由漫游定时存档 ----
    {
      const v = Math.abs(this.player.speed);
      if (v >= ODO_MIN_SPEED) {
        const step = Math.min(v * dt, ODO_FRAME_CAP); // 单帧钳位防大 dt 刷分
        this.odoCarry += step;
        this.odoTotal += step;
        if (this.slotId >= 0) {
          this.progressionCheck += step;
          if (this.progressionCheck >= 25) {
            const distance = this.progressionCheck;
            this.progressionCheck = 0;
            if (this.updateProgression({ distance, 'long-drive': distance })) this.save();
          }
        }
        let gained = 0;
        while (this.odoCarry >= ODO_STEP) { this.odoCarry -= ODO_STEP; gained += ODO_REWARD; }
        if (gained > 0) {
          this.credits += gained;
          if (this.mode === 'free') this.toast(`💎 里程积分 +${gained}`, 1200); // 比赛中直接入账，不弹里程提示
        }
      }
      if (this.mode === 'free' && this.state === 'running') {
        this._autosaveT += dt;
        if (this._autosaveT >= 60) { this._autosaveT = 0; this.save(); } // 存档触发点 3
      }
    }

    // Gates use pre-collision motion, but settlement happens after collision and mileage.
    const finishShake = this.race.advance(dt, previous, driven, prevSpeed, driveSpeed, recovered);
    if (finishShake !== undefined) return finishShake;
    this.race.updateMarkers();
    if (this.mode === 'free') this.roam.update(dt, previous ? Math.hypot(driven.x-previous.x, driven.z-previous.z) : 0, recovered);

    // HUD (per-frame writes live in hud.js; game only passes a read-only view)
    renderHud({ speed: this.player.speed, elapsed: this.elapsed, credits: this.credits, mode: this.mode,
      lap: this.lap, laps: this.program?.laps ?? 1, collected: this.collected, rings: this.rings.length });
    this.navTick(dt); // 导航：进度/偏航重算/到达判定（v2.18）
    this.drawMinimap();

    // 引擎音（v2.26：油门双变量调制——地板油透亮、松油回闷）
    this.audio.setSpeed(this.player.speed, true, this.player.throttleSm, {
      wet: this.player.wet, snow: this.player.snow, surf: this.player.surf, slip: this.player.slip,
      braking: res.braking || input.handbrake,
    });

    // 相机抖动（高速 + 碰撞）
    return Math.max(
      Math.max(0, (Math.abs(this.player.speed) - 30) / 40),
      this.crashShake
    );
  }

  updateWheelFeedback(dt, res) {
    const p = this.player;
    if (this._wasInWater) { this.sprayCarry = 0; return; }
    const snow = p.snow > .25;
    const wet = p.wet > .22;
    const speed = Math.abs(p.speed);
    const sy = Math.sin(p.yaw), cy = Math.cos(p.yaw);
    if (!snow && !wet && res.dust) this.dust.emit(p.pos.x - sy * 1.6, p.pos.y + .3, p.pos.z - cy * 1.6);
    const mud = !snow && wet && p.surf === 'dirt';
    const traction = snow ? p.snow : wet && (mud || p.surf === 'pave') ? p.wet : 0;
    // Cosmetic only: travel through wet dirt builds a film; wet pavement washes it off.
    const distance = Math.max(0, speed - 5) * dt;
    const change = mud ? p.wet / 110 : !snow && wet && p.surf === 'pave' ? -p.wet / 240 : 0;
    p.mudFilm = Math.min(1, Math.max(0, (p.mudFilm ?? 0) + distance * change));
    const slip = Math.min(1, Math.abs(p.slip) * 5 + (res.skid ? .30 : 0));
    const rate = speed > 5 && traction ? Math.min(20, traction * ((speed - 5) * .65 + 14 * slip)) : 0;
    this.sprayCarry = rate ? this.sprayCarry + dt * rate : 0;
    const spray = this.sprayCarry >= 1;
    if (spray) this.sprayCarry %= 1;
    if (!res.skid && !spray) return;
    for (let side = -1; side <= 1; side += 2) {
      const x = p.pos.x + side * .92 * cy - 1.35 * sy;
      const z = p.pos.z - side * .92 * sy - 1.35 * cy;
      if (res.skid && !snow) this.skids.add(x, z, p.yaw, p.pos.y);
      if (res.drifting && !snow && !wet && !res.dust) this.smoke.emit(x, p.pos.y + .4, z);
      if (spray) {
        this.spray.emit(x, p.pos.y + .22, z, sy, cy, side, snow, speed, mud);
        // Fill the wake at speed without adding another particle batch.
        if (!snow && speed > 20) this.spray.emit(x - sy * .48, p.pos.y + .15, z - cy * .48, sy, cy, side, false, speed, mud);
      }
    }
  }

  // ---- UI 绑定 ----
  bindUI() {
    this.race.bindUI();
    $('btn-menu2').onclick = () => this.toMenu();
    $('btn-pause').onclick = () => this.togglePause();
    $('btn-resume').onclick = () => this.togglePause();
    $('btn-pause-menu').onclick = () => this.toMenu();
    this.navigation.bindUI();
    window.addEventListener('keydown', (e) => {
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      const key = e.key.toLowerCase();
      if ($('bigMap').style.display !== 'none') {
        if (key === 'm') this.closeBigMap();
        return;
      }
      if (key === 'm') this.openBigMap();
      if (key === 'e' && this.state === 'running') {
        if (this.promptEvent) this.acceptEvent();
        else this.roam.join();
      }
      if (key === 'x') this.roam.skip();
    });
  }
}

