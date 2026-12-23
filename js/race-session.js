// Owns event setup, race opponents, timing/checkpoints, prompts and settlement.
import * as THREE from 'three';
import { gyroState, clearTouchSteering } from './input.js';
import { eventReward, markRaceResult, rewardPreview } from './economy.js';
import { RACE_PROGRAM, gateAt, crossingFraction, sectorProjection, paceProfile, raceFinishDistance } from './race-rules.js';
import { fmtTime } from './hud.js';

const RECORD_VERSION = new Set(['race', 'time', 'drag', 'sprint_highway', 'sprint_canyon', 'sprint_lakeside', 'offroad_stampede', 'sprint_summit', 'race_city']);
const $ = (id) => document.getElementById(id);

export class RaceSession {
  constructor(game) {
    this.game = game;
    this.lap = 1;
    this.nextGate = 0;
    this.countdown = 0;
    this.dismissedFor = null;
    this.sprint = null;
    this.buildRings();
    this.buildEvents();
  }

  // ---- 地图活动（Forza 式光柱：开进去即可报名）----
  buildEvents() {
    const g = this.game;
    const scene = g.track.gatesGroup.parent;
    const OFF = 12; // 活动牌距路缘的横向距离（路外，不挡道）
    const mkPos = (t, lateral) => {
      const p = g.track.curve.getPointAt(t);
      const tan = g.track.curve.getTangentAt(t).setY(0).normalize();
      const side = new THREE.Vector3(tan.z, 0, -tan.x);
      return p.clone().addScaledVector(side, lateral).setY(0);
    };
    const S = g.track.strip;
    this.events = [
      {
        mode: 'race', name: '🏁 公路环道赛', desc: `${RACE_PROGRAM.race.laps} 圈 · 对抗 ${g.ais.length} 名 AI`,
        color: 0xffaa22, radius: 14, pos: mkPos(0.008, OFF),
      },
      {
        mode: 'time', name: '⏱ 单圈计时赛', desc: '单圈冲刺 · 冲击最速纪录',
        color: 0x44ddff, radius: 14, pos: mkPos(0.5, OFF),
      },
      {
        mode: 'collect', name: '💠 能量环收集', desc: '收集 14 个能量环',
        color: 0x22dd88, radius: 14, pos: mkPos(0.75, OFF),
      },
      {
        mode: 'drag', name: '🚀 直线加速赛', desc: `${S.finish} m 计时区 · 用时越短越好`,
        color: 0xff4455, radius: 16, pos: new THREE.Vector3(S.ax + 12, 0, S.az + 20),
      },
    ];
    // ---- v2.32 冲刺赛 ×3 + 越野赛 ×1（Forza 式点对点）----
    // 路线来自 world.sprintRoutes（ribbon 切片 / 野径扰动生成），零建模成本；
    // desc 里的里程按实际路线长度生成，基础奖励文案与 economy.js 奖励表一致
    const SR = g.world.sprintRoutes;
    const sprintDefs = [
      { key: 'sprint_highway', mode: 'sprint', route: SR.highway, name: '🏁 高速冲刺',
        desc: '高速直通段 · 3 名 AI', color: 0xff77cc },
      { key: 'sprint_canyon', mode: 'sprint', route: SR.canyon, name: '🏁 峡谷冲刺',
        desc: '国道 · 西河桥 · 3 名 AI', color: 0xff77cc },
      { key: 'sprint_lakeside', mode: 'sprint', route: SR.lakeside, name: '🏁 镜湖冲刺',
        desc: '镜湖西岸 · 3 名 AI', color: 0xff77cc },
      { key: 'offroad_stampede', mode: 'offroad', route: SR.offroad, name: '🌲 越野 · 湖东狂飙',
        desc: '野地检查点拉力 · 推荐越野车', color: 0x88ff44 },
      // P16.3
      { key: 'sprint_summit', mode: 'sprint', route: SR.summit, name: '⛰ 纳尔山爬坡赛',
        desc: '山脚 → 山顶 · 推荐高抓地车', color: 0xffe066 },
      { key: 'race_city', mode: 'sprint', route: SR.city, name: '🏙 城区街道赛',
        desc: '霓虹城区 · 弯多撞墙风险高', color: 0x9fd8ff },
    ];
    for (const d of sprintDefs) {
      // 报名光柱立在起点路侧：试多个横向偏移，取第一个离所有路面 ≥6m 的位置
      //（湖滨路/国道起点在城市路口内，四面皆路 → 报名点顺路后挪到出城直段 6% 处）
      const R = d.route;
      const s0 = R.samples[Math.floor(R.samples.length * 0.06)];
      let pos = null;
      for (const off of [12, -12, 20, -20, 28, -28]) {
        const cand = s0.pos.clone().addScaledVector(s0.side, off).setY(0);
        if (g.world.distToRoads(cand.x, cand.z) > 6) { pos = cand; break; }
      }
      d.pos = pos || s0.pos.clone().addScaledVector(s0.side, 12).setY(0);
      d.radius = 16;
      const cfg = RACE_PROGRAM[d.key];
      const laps = cfg.laps > 1 ? `${cfg.laps} 圈 · 每圈 ` : '';
      const km = raceFinishDistance(R, cfg, R.length * cfg.finish) / 1000;
      d.desc = `${km.toFixed(2)} km · ${laps}${cfg.gates - 1} 门 + 终点 · ${d.desc}`;
      this.events.push(d);
    }
    this.sprintDefs = sprintDefs;
    // Low-key beacon, ground ring and a nameplate revealed on approach.
    this.eventMarkers = [];
    this.eventGroup = new THREE.Group();
    const beamMatOf = (c) => new THREE.MeshBasicMaterial({
      color: c, transparent: true, opacity: 0.085,
      blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
    });
    for (const ev of this.events) {
      ev.pos.y = g.heightAt(ev.pos);
      const beam = new THREE.Mesh(
        new THREE.CylinderGeometry(0.5, 0.95, 11, 12, 1, true),
        beamMatOf(ev.color)
      );
      const y = ev.pos.y;
      beam.position.copy(ev.pos).setY(y + 5.5);
      this.eventGroup.add(beam);
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(3.2, 0.09, 8, 26),
        new THREE.MeshStandardMaterial({
          color: ev.color, emissive: ev.color, emissiveIntensity: 0.68, metalness: 0.4, roughness: 0.3,
        })
      );
      ring.rotation.x = Math.PI / 2;
      ring.position.copy(ev.pos).setY(y + 0.25);
      this.eventGroup.add(ring);
      // 名牌
      const cv = document.createElement('canvas');
      cv.width = 256; cv.height = 72;
      const cx2 = cv.getContext('2d');
      cx2.fillStyle = 'rgba(8,16,30,0.78)';
      cx2.fillRect(0, 0, 256, 72);
      cx2.strokeStyle = `#${ev.color.toString(16).padStart(6, '0')}`;
      cx2.lineWidth = 3;
      cx2.strokeRect(1.5, 1.5, 253, 69);
      cx2.font = '600 30px "Segoe UI", "PingFang SC", sans-serif';
      cx2.fillStyle = '#ffffff';
      cx2.textAlign = 'center';
      cx2.textBaseline = 'middle';
      cx2.fillText(ev.name, 128, 38);
      const tex = new THREE.CanvasTexture(cv);
      tex.colorSpace = THREE.SRGBColorSpace;
      const label = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
      label.scale.set(14, 3.94, 1);
      label.position.copy(ev.pos).setY(y + 4.9);
      label.visible = false;
      this.eventMarkers.push({ ev, beam, label });
      this.eventGroup.add(label);
    }
    this.eventGroup.visible = false; // 仅自由漫游时可见
    scene.add(this.eventGroup);
    this.promptEvent = null;

    // ---- v2.32 赛事检查点门组（每条路线独立 Group，仅该赛事进行中可见）----
    // 门的位置和有效宽度同时用于渲染和计时。
    this.sprintGateGroups = {};
    this.circuitPace = paceProfile(g.track, RACE_PROGRAM.race.grip);
    const gateMat = (c) => new THREE.MeshStandardMaterial({
      color: c, emissive: c, emissiveIntensity: 1.8, metalness: 0.3, roughness: 0.4,
    });
    for (const d of this.sprintDefs) {
      const group = new THREE.Group();
      const R = d.route;
      const { gates: nGates, grip, finish } = RACE_PROGRAM[d.key];
      d.gates = [];
      d.limit = paceProfile(R, grip);
      for (let k = 1; k <= nGates; k++) {
        const isFinish = k === nGates;
        const t = finish * k / nGates;
        const gate = gateAt(R, t, R.width / 2 + 1.35);
        const { pos: p, tan, halfWidth: half } = gate;
        d.gates.push(gate);
        const side = new THREE.Vector3(tan.z, 0, -tan.x);
        for (const sgn of [-1, 1]) {
          const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.22, 5, 8), gateMat(d.color));
          pole.position.copy(p).addScaledVector(side, sgn * half);
          pole.position.y = g.world.heightAt(pole.position) + 2.5;
          group.add(pole);
        }
        const beam = new THREE.Mesh(
          new THREE.BoxGeometry(half * 2 + 0.6, 0.28, 0.28),
          gateMat(isFinish ? 0xffdd44 : d.color)
        );
        beam.position.copy(p).setY(p.y + 5.1);
        beam.rotation.y = Math.atan2(tan.x, tan.z) + Math.PI / 2;
        group.add(beam);
        if (isFinish) { // 终点旗门横幅
          const banner = new THREE.Mesh(
            new THREE.BoxGeometry(half * 2, 1.1, 0.06),
            new THREE.MeshBasicMaterial({ color: 0x111418, transparent: true, opacity: 0.85 })
          );
          banner.position.copy(p).setY(p.y + 4.4);
          banner.rotation.y = beam.rotation.y;
          group.add(banner);
        }
      }
      group.visible = false;
      scene.add(group);
      this.sprintGateGroups[d.key] = group;
    }
  }

  // ---- 收集挑战：发光圆环 ----
  buildRings() {
    const g = this.game;
    this.rings = [];
    this.ringGroup = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial({
      color: 0x22ddff, emissive: 0x22ddff, emissiveIntensity: 2.4, metalness: 0.5, roughness: 0.2,
    });
    const geo = new THREE.TorusGeometry(3.4, 0.32, 10, 28);
    const N = 14;
    for (let k = 0; k < N; k++) {
      const t = (k + 0.5) / N;
      const p = g.track.curve.getPointAt(t);
      const tan = g.track.curve.getTangentAt(t).setY(0).normalize();
      const side = new THREE.Vector3(tan.z, 0, -tan.x);
      const ring = new THREE.Mesh(geo, mat);
      ring.position.copy(p).addScaledVector(side, (Math.random() * 2 - 1) * 4).setY(2.2);
      ring.lookAt(ring.position.clone().add(tan));
      this.ringGroup.add(ring);
      this.rings.push(ring);
    }
    this.ringGroup.visible = false;
    g.track.gatesGroup.parent.add(this.ringGroup); // 挂到 scene
  }

  // ---- 模式启动 ----
  startMode(mode, ev = null) {
    const g = this.game;
    clearTouchSteering();
    g.sprayCarry = 0;
    g.mode = mode;
    this.sprint = null;
    const def = mode === 'sprint' || mode === 'offroad'
      ? this.sprintDefs.find(d => d.mode === mode && d.key === ev?.key) ?? this.sprintDefs.find(d => d.mode === mode)
      : null;
    this._activeKey = def?.key ?? mode;
    this.program = RACE_PROGRAM[this._activeKey];
    this.splits = this._activeKey === 'sprint_summit' ? [] : null;
    this.splitReference = this.splits ? g.summitSplits : null;
    $('split-line').hidden = true;
    g.state = mode === 'free' ? 'running' : 'countdown';
    this.countdown = this.program?.countdown ?? 0;
    this._lastCnt = null;
    g._stateBeforePause = null;
    g.elapsed = 0;
    this.lap = 1;
    this.nextGate = 0;
    this.collected = 0;
    this.topSpeed = 0;
    this.rank = 0;
    this.raceProgress = 0;
    this.raceCursor = 0;
    this.onRaceLine = true;
    g.waterT = 0;
    g._wasInWater = false;
    g.syncPowertrain();
    g.audio.init();
    if (g.audio.enabled && g.audio.ctx?.state === 'suspended') g.audio.ctx.resume().catch(() => {});
    g.setPromptEvent(null);

    const S = g.track.strip;
    if (mode === 'drag') {
      const dx = (S.bx - S.ax) / S.length, dz = (S.bz - S.az) / S.length;
      const tan = new THREE.Vector3(dx, 0, dz);
      g.player.reset(new THREE.Vector3(S.ax, 0, S.az), Math.atan2(dx, dz));
      this.dragGate = { pos: g.player.pos.clone().addScaledVector(tan, S.finish), tan, halfWidth: S.width / 2 };
    } else if (def || mode === 'race' || mode === 'time') {
      const R = def?.route ?? g.track;
      const grid = (slot) => ({ distance: 3 + 7 * Math.floor(slot / 2), lane: (slot % 2 ? 1 : -1) * Math.min(2.8, (R.width ?? 14) * 0.27) });
      const spot = grid(mode === 'time' ? 2 : 1);
      const t = spot.distance / R.length;
      const tan = R.curve.getTangentAt(t).setY(0).normalize();
      const pos = R.curve.getPointAt(t).addScaledVector(new THREE.Vector3(tan.z, 0, -tan.x), spot.lane);
      g.player.reset(pos, Math.atan2(tan.x, tan.z));
      this.raceProgress = spot.distance;
      if (def) this.sprint = { def, R, playerTotal: spot.distance, nextCp: 0, cps: def.gates };
      if (mode !== 'time') g.ais.forEach((ai, i) => {
        const start = grid(i < 2 ? i + 2 : 0);
        ai.resetRace(R, start.distance, start.lane, {
          speed: this.program.pace[i],
          accel: [7.2, 8.1, 9][i], reaction: [0.64, 0.38, 0.22][i],
          limit: def?.limit ?? this.circuitPace,
        });
      });
    } else {
      g.player.reset(g.track.startPos, g.track.startYaw);
    }
    g.lastRoadPos.copy(g.player.pos);

    const raceLike = mode === 'race' || mode === 'time';
    const sprintLike = mode === 'sprint' || mode === 'offroad';
    const showAI = mode === 'race' || sprintLike; // 冲刺/越野赛 AI 同场竞技
    g.track.gatesGroup.visible = raceLike;
    this.ringGroup.visible = mode === 'collect';
    this.eventGroup.visible = mode === 'free'; // 光柱只在漫游时可见
    // ★ 赛事门组：只亮当前赛事的（其余全隐藏，含离开时熄灭）
    for (const [k, g] of Object.entries(this.sprintGateGroups)) {
      g.visible = sprintLike && this.sprint && this.sprint.def.key === k;
    }
    // ★ 护栏仅主环道比赛时出现（漫游自由越野，直线赛道开阔，冲刺赛跑公共路不设栏）
    if (g.track.railGroup) g.track.railGroup.visible = raceLike;
    g.ais.forEach((a) => { a.group.visible = showAI; });
    // P15：比赛 AI 按赛事选车——公路赛跑车组 / 越野赛越野组；漫游回跑车组。
    // 换模只改外观（group/wheels），resetRace 的 pace 与 finishTime 不受影响。
    if (showAI || mode === 'free') {
      g.trafficVisuals?.applyRace(g.ais,
        mode === 'offroad' ? 'raceRough' : (mode === 'sprint' && def?.route?.id === 'offroad' ? 'raceRough' : 'raceRoad'),
        g.getTemplate);
    }
    // 自由漫游：AI 车随机相位分散到环道各处巡航（不再停在起步格"陪着"玩家）
    if (mode === 'free') {
      g.ais.forEach((ai, i) => {
        ai.group.visible = true;
        ai.lane = [-3.5, 2, 3.8][i];
        ai.route = g.track;
        ai.finishTime = null;
        ai.total = Math.random() * g.track.length;
        ai.speed = 0;
        ai.reaction = 0.2 + Math.random() * 0.5;
        ai.placeOn(g.track);
      });
    }
    // NPC 车流只在漫游/收集时出现（比赛让路，直线赛道空旷）
    g.traffic.forEach((t) => { t.group.visible = mode === 'free' || mode === 'collect'; });
    for (const r of this.rings) { r.userData.done = false; r.visible = true; }

    $('menu').style.display = 'none';
    $('result').style.display = 'none';
    $('pauseMenu').style.display = 'none'; // 直调 startMode（测试）时兜底清掉暂停菜单
    $('hud').style.display = 'block';
    $('controls').style.display = 'flex';
    // 收集挑战显示已收集数；直线加速赛复用该栏显示剩余距离；冲刺赛显示检查点进度
    const infoBox = mode === 'collect' ? 'collect'
      : (mode === 'drag' ? 'drag' : (sprintLike ? 'cp' : null));
    $('collect-label').textContent = infoBox === 'cp' ? '检查点'
      : (infoBox === 'drag' ? '剩余' : '能量环');
    $('collect-box').style.display = infoBox ? 'block' : 'none';
    $('collect-val').textContent = infoBox === 'drag' ? `${S.finish} m`
      : (infoBox === 'cp' ? `0 / ${this.sprint.cps.length}` : '0 / 14');
    $('lap-box').style.display = raceLike || this.program?.laps > 1 ? 'block' : 'none';
    $('rank-box').style.display = mode === 'race' || sprintLike ? 'block' : 'none';
    // v2.32：sprint 分支文案延迟取值（对象字面量会急切求值，free 模式下 sprint 为 null）
    const defName = this.sprint ? this.sprint.def.name.replace(/^🏁 |^🌲 /, '') : '';
    const modeName = {
      race: `🏁 竞速赛 ${RACE_PROGRAM.race.laps}圈`, time: `⏱ 计时赛 ${RACE_PROGRAM.time.laps}圈`, collect: '💠 收集挑战',
      drag: '🚀 直线加速赛', free: '🌊 自由漫游',
      sprint: `🏁 冲刺赛 · ${defName}`,
      offroad: `🌲 越野赛 · ${defName}`,
    };
    $('mode-val').textContent = modeName[mode];
    const best = this.getBest(this._activeKey);
    $('best-line').style.display = best ? 'block' : 'none';
    if (best) $('best-val').textContent = fmtTime(best);
    $('lap-val').textContent = `1 / ${this.program?.laps ?? 1}`;
    $('rank-val').textContent = `${g.ais.length + 1} / ${g.ais.length + 1}`;
    if (mode === 'free') {
      g.toast('开到地图上的彩色光柱即可报名比赛', 3500);
    } else {
      g.toast('准备…', 1200);
      // 陀螺仪不可用时仍可使用触屏方向键。
      if (/Mobi|Android|iPhone|iPad/i.test(navigator.userAgent) && !gyroState.enabled) {
        g.toast('可用屏幕方向键转向，也可在主菜单开启陀螺仪', 3500);
      }
    }
  }

  // ---- 活动报名 / 返回漫游 ----
  setPromptEvent(ev) {
    const g = this.game;
    if (ev === this.promptEvent) return;
    this.promptEvent = ev;
    if (ev) {
      $('ep-name').textContent = ev.name;
      $('ep-desc').textContent = [ev.desc, rewardPreview(ev.key ?? ev.mode, g.raceLog)].filter(Boolean).join(' · ');
      $('event-prompt').style.display = 'flex';
      g.audio.beep(520, 0.12, 0.15);
    } else {
      $('event-prompt').style.display = 'none';
    }
  }

  // 「稍后再说」：本光柱标记为已忽略，驶出范围前不再弹出

  dismissPrompt() {
    const g = this.game;
    if (this.promptEvent) this.dismissedFor = this.promptEvent;
    g.setPromptEvent(null);
  }

  getBest(key) {
    const g = this.game;
    if (RECORD_VERSION.has(key)) key += '_p11';
    if (g.bests) return g.bests[key] || null;
    const v = parseFloat(localStorage.getItem(`rg_best_${key}`) || '');
    return v > 0 ? v : null;
  }

  setBest(key, t) {
    const g = this.game;
    if (RECORD_VERSION.has(key)) key += '_p11';
    if (g.bests) {
      if (!g.bests[key] || t < g.bests[key]) { g.bests[key] = t; return true; }
      return false;
    }
    const cur = parseFloat(localStorage.getItem(`rg_best_${key}`) || '');
    if (!cur || t < cur) { localStorage.setItem(`rg_best_${key}`, t.toFixed(1)); return true; }
    return false;
  }

  acceptEvent() {
    const g = this.game;
    if (!this.promptEvent) return;
    const ev = this.promptEvent;
    this.returnPos = g.player.pos.clone(); // 完赛后送回报名点
    g.setPromptEvent(null);
    g.startMode(ev.mode, ev);
    g.toast(`已报名：${ev.name}`, 2000);
  }

  returnToFree() {
    const g = this.game;
    const p = this.returnPos || g.track.startPos;
    const yaw = g.player.yaw;
    g.startMode('free');
    g.player.reset(p.clone().setY(g.heightAt(p)), yaw);
    g.lastRoadPos.copy(g.player.pos);
  }

  finish() {
    const g = this.game;
    if (g.state !== 'running' || g.mode === 'free') return;
    g.state = 'finished';
    $('split-line').hidden = true;
    clearTouchSteering();
    g.audio.setSpeed(0, false);
    let title = '🏁 完成！', line = '';
    const sprintLike = !!this.sprint;
    const key = this._activeKey;
    const rank = this.rank;
    if (g.mode === 'race' || sprintLike) {
      title = rank === 1 ? '🏆 冠军！' : `第 ${rank} 名`;
      line = `用时 ${fmtTime(g.elapsed)}`;
    } else if (g.mode === 'drag') {
      title = '🚀 冲线！';
      line = `用时 ${fmtTime(g.elapsed)} · 尾速 ${Math.round(this.topSpeed * 3.6)} km/h`;
    }
    // 纪录（槽位表优先，测试无档时回退全局键）
    const isRecord = this.setBest(key, g.elapsed);
    if (g.mode === 'drag') {
      if (isRecord) line += `（新纪录！）`;
    } else if (g.mode !== 'race' && g.mode !== 'free') {
      const best = this.getBest(key);
      if (isRecord) line += ` · 新纪录 ${fmtTime(g.elapsed)}！`;
      else if (g.mode !== 'collect') line += ` · 纪录 ${fmtTime(best)}`;
    }
    if (this.splits && this.splits.length === this.program.gates) {
      const comparison = this.splitReference;
      if (comparison) {
        const sectors = this.splits.map((time, i) => (time - (this.splits[i - 1] ?? 0)) -
          (comparison[i] - (comparison[i - 1] ?? 0)));
        const slowest = Math.max(...sectors);
        if (slowest >= .05) line += `\n第 ${sectors.indexOf(slowest) + 1} 段比参考慢 ${slowest.toFixed(2)} 秒`;
      }
      if (!comparison || g.elapsed < comparison.at(-1)) {
        g.summitSplits = this.splits.slice();
        line += comparison ? '\n刷新分段参考' : '\n已建立分段参考，下次挑战可比较';
      }
    }
    // ---- 积分结算（v2.32）：名次奖 + 破纪录翻倍 + 首胜加成，写入槽位 ----
    let reward = 0;
    if (g.slotId >= 0 && key) {
      reward = eventReward(key, rank, isRecord, g.raceLog);
      if (reward > 0) {
        g.credits += reward;
        markRaceResult(key, rank, g.raceLog);
        const road = g.mode === 'race' || g.mode === 'sprint';
        const rain = g.weatherType?.() === 'rain';
        if (rain && rank === 1) g.rainWin = true;
        const extra = g.updateProgression({ road: +road, race: +(rank === 1), rain: +(road && rain),
          offroad: +(g.mode === 'offroad') }, undefined, true);
        line += `\n💎 +${reward} 积分${extra ? ` · 目标奖励 +${extra}` : ''}（余额 ${g.credits}）`;
      }
      g.save(); // 比赛结算 = 存档触发点 1
    }
    $('time-val').textContent = fmtTime(g.elapsed);
    if (g.mode === 'drag') $('collect-val').textContent = '0 m';
    $('res-title').textContent = title;
    $('res-line').textContent = line;
    $('result').style.display = 'flex';
    g.audio.beep(660, 0.3);
    setTimeout(() => g.audio.beep(990, 0.4), 200);
  }

  resetForMenu() {
    const g = this.game;
    g.track.gatesGroup.visible = false;
    for (const g of Object.values(this.sprintGateGroups)) g.visible = false;
    this.eventGroup.visible = false;
    if (g.track.railGroup) g.track.railGroup.visible = false;
    g.traffic.forEach((t) => { t.group.visible = false; });
    this.ringGroup.visible = false;
    g.player.reset(g.track.startPos, g.track.startYaw);
  }

  tickCountdown(dt) {
    const g = this.game;
    this.countdown -= dt;
    const n = Math.ceil(this.countdown);
    if (n !== this._lastCnt && n > 0) { g.audio.beep(440, 0.2); g.toast(`${n}`, 900); }
    if (this.countdown <= 0) {
      g.state = 'running';
      g.audio.beep(880, 0.35, 0.3);
      g.toast('GO!', 800);
    }
    this._lastCnt = n;
    g.player.syncMesh();
  }

  get usesGates() {
    return this.game.mode === 'race' || this.game.mode === 'time' || this.game.mode === 'drag' || !!this.sprint;
  }

  updateOpponents(dt, wet) {
    const g = this.game;
    if (g.mode !== 'race' && !this.sprint) return;
    const route = this.sprint?.R ?? g.track;
    const finish = raceFinishDistance(route, this.program, this.sprint?.cps.at(-1).distance);
    const traffic = g.ais.map(a => ({ total: a.total, lane: a.lane, speed: a.speed, finishTime: a.finishTime }));
    const player = g.player;
    // A rally car on grass is still a rival; only ignore cars far off the event line.
    if (this.onRaceLine && player.speed >= 0) {
      // 多圈 sprint（如城区街道赛）第 2 圈 raceProgress > length，闭合路线需取模
      const t = route.closed ? this.raceProgress % route.length / route.length : Math.min(1, this.raceProgress / route.length);
      const cp = route.curve.getPointAt(t), dir = route.curve.getTangentAt(t);
      traffic.push({ total: this.raceProgress, lane: (player.pos.x - cp.x) * dir.z - (player.pos.z - cp.z) * dir.x,
        speed: player.speed, finishTime: null });
    }
    // Snow is folded into the same effective-slip channel as the player (car.gripWet), so AI pace drops in snow too.
    const slip = g.player.gripWet ? g.player.gripWet() : wet;
    g.ais.forEach((ai, i) => ai.updateRace(dt, route, traffic.filter((_, j) => i !== j), slip, g.elapsed, finish));
    for (const ai of g.ais) {
      if (Math.abs(ai.pos.y - g.player.pos.y) < 2.5) g.carVsCar(g.player, ai, true);
    }
  }

  recordSplit(time) {
    const i = this.splits.length;
    this.splits.push(time);
    const line = $('split-line');
    const reference = this.splitReference?.[i];
    const delta = time - reference;
    const even = Math.abs(delta) < .005;
    line.textContent = reference == null ? `第 ${i + 1} 门 · ${fmtTime(time)}`
      : `第 ${i + 1} 门 · ${even ? '持平' : `${delta < 0 ? '快' : '慢'} ${Math.abs(delta).toFixed(2)} 秒`}`;
    line.dataset.pace = delta >= .005 ? 'behind' : 'neutral';
    line.hidden = false;
  }

  advance(dt, previous, driven, prevSpeed, driveSpeed, recovered) {
    const g = this.game;
    const raceLike = g.mode === 'race' || g.mode === 'time';
    const hasOpponents = g.mode === 'race' || !!this.sprint;
    const maxTravel = Math.max(Math.abs(prevSpeed), Math.abs(driveSpeed)) * dt + 2;
    // Ignore collision separation and recovery teleports when awarding checkpoints.
    const check = gate => recovered ? null : crossingFraction(previous, driven, gate, maxTravel);
    if (raceLike || this.sprint) {
      const gates = this.sprint?.cps ?? g.track.raceGates;
      const R = this.sprint?.R ?? g.track;
      const base = (this.lap - 1) * R.length;
      const last = this.nextGate === 0 ? 0 : gates[this.nextGate - 1].distance;
      const next = this.nextGate === gates.length - 1 && raceLike ? R.length : gates[this.nextGate].distance;
      const projection = sectorProjection(R, g.player.pos, this.raceCursor, last, next, (R.width ?? 14) / 2 + 2);
      this.onRaceLine = !!projection;
      if (projection) {
        this.raceCursor = projection.index;
        this.raceProgress = base + Math.max(last, Math.min(next - 0.01, projection.distance));
      }
      const crossed = check(gates[this.nextGate]);
      if (crossed !== null) {
        this.raceProgress = base + next;
        this.raceCursor = Math.floor((next % R.length) / R.length * (R.samples.length - 1));
        this.nextGate++;
        if (this.sprint) {
          this.sprint.nextCp = this.nextGate;
          $('collect-val').textContent = `${this.nextGate} / ${gates.length}`;
          g.audio.beep(700 + this.nextGate * 40, 0.12, 0.2);
          if (this.splits) this.recordSplit(g.elapsed - dt * (1 - crossed));
        }
        if (this.nextGate === gates.length) {
          if (this.lap === (this.program.laps ?? 1)) {
            g.elapsed -= dt * (1 - crossed);
            if (hasOpponents) {
              this.rank = 1 + g.ais.filter(a => a.finishTime != null && a.finishTime < g.elapsed).length;
              $('rank-val').textContent = `${this.rank} / ${g.ais.length + 1}`;
            }
            g.finish();
            return g.crashShake;
          }
          this.lap++;
          this.nextGate = 0;
          if (this.sprint) {
            this.sprint.nextCp = 0;
            $('collect-val').textContent = `0 / ${gates.length}`;
          }
          g.toast(`第 ${this.lap} 圈！`, 1200);
        } else if (this.sprint) g.toast(`检查点 ${this.nextGate} / ${gates.length}`, 900);
      }
      if (this.sprint) this.sprint.playerTotal = this.raceProgress;
      if (hasOpponents) {
        this.rank = 1 + g.ais.filter(a => a.finishTime != null || a.total > this.raceProgress).length;
        $('rank-val').textContent = `${this.rank} / ${g.ais.length + 1}`;
      }
    }

    // 收集挑战
    if (g.mode === 'collect') {
      for (const r of this.rings) {
        if (r.userData.done) continue;
        const dx = r.position.x - g.player.pos.x;
        const dz = r.position.z - g.player.pos.z;
        if (dx * dx + dz * dz < 20) {
          r.userData.done = true;
          r.visible = false;
          this.collected++;
          g.audio.beep(700 + this.collected * 60, 0.15, 0.25);
          if (this.collected >= this.rings.length) { g.finish(); return 0; }
          g.toast(`💠 ${this.collected} / ${this.rings.length}`, 900);
        }
      }
      this.ringGroup.children.forEach((r) => { if (!r.userData.done) r.rotateZ(dt * 2); });
    }

    if (g.mode === 'drag') {
      const { pos, tan } = this.dragGate;
      const remain = (pos.x - g.player.pos.x) * tan.x + (pos.z - g.player.pos.z) * tan.z;
      $('collect-val').textContent = `${Math.max(0, Math.round(remain))} m`;
      const crossed = check(this.dragGate);
      if (crossed !== null) {
        this.topSpeed = Math.max(0, prevSpeed + (driveSpeed - prevSpeed) * crossed);
        g.elapsed -= dt * (1 - crossed);
        g.finish();
        return g.crashShake;
      }
    }
  }

  updateMarkers() {
    const g = this.game;
    // 自由漫游：靠近活动光柱弹报名面板；光环常转
    if (g.mode === 'free') {
      let near = null, nearest = Infinity;
      for (const ev of this.events) {
        const distance = ev.pos.distanceTo(g.player.pos);
        if (distance < ev.radius && distance < nearest) { near = ev; nearest = distance; }
      }
      if (!near) this.dismissedFor = null;                 // 先判"是否真的驶出范围"
      if (near && near === this.dismissedFor) near = null; // 再过滤已忽略的活动
      g.setPromptEvent(near);
      for (const { ev, beam, label } of this.eventMarkers) {
        const distance = ev.pos.distanceTo(g.player.pos);
        beam.visible = distance < 300;
        beam.material.opacity = 0.085 * (1 - THREE.MathUtils.smoothstep(distance, 100, 300));
        label.visible = distance < 85;
        label.material.opacity = 1 - THREE.MathUtils.smoothstep(distance, 44, 85);
      }
    } else if (this.promptEvent) {
      g.setPromptEvent(null);
    }
  }

  bindUI() {
    const g = this.game;
    // Restart the same route when multiple events share a mode.
    $('btn-restart').onclick = () => g.startMode(g.mode, this.sprint?.def ?? null);
    $('btn-join').onclick = () => g.acceptEvent();
    $('btn-dismiss').onclick = () => g.dismissPrompt();
    $('btn-roam').onclick = () => g.returnToFree();
  }
}
