// save.js — 存档管理器（v2.32）：localStorage 3 槽位 + 最近槽位指针 + 纪录迁移
// Schema 见 docs/DESIGN_GAME_SYSTEMS.md §1.2；单机离线，数据量 <2KB/槽位。
// 红线：绝不把 GLB/贴图等二进制入库；读档统一 normalize() 兜缺省字段。

import { hasWon } from './economy.js';
import { dailyState, normalizeAchievements } from './progression.js';
import { DECALS } from './decals.js';
import { CAR_SPECS } from './cars.js';
import { RACE_PROGRAM } from './race-rules.js';

const SLOT_KEYS = ['rg_save_slot0', 'rg_save_slot1', 'rg_save_slot2'];
const LAST_KEY = 'rg_save_last';
export const MAX_SLOTS = 3;
export const MAX_BACKUP_BYTES = 128 * 1024;
const backupFormat = 'neon-rush-slot';
const ids = new Set(CAR_SPECS.map(({ id }) => id));
const object = (v) => v && typeof v === 'object' && !Array.isArray(v);
const metric = (v, max = Number.MAX_SAFE_INTEGER) => Number.isFinite(v) ? Math.max(0, Math.min(max, v)) : 0;
const entries = (v) => Object.entries(object(v) ? v : {});
// 槽位内纪录键（含 v2.32 新赛事）
export const BEST_KEYS = ['race', 'time', 'drag', 'collect', 'sprint_highway', 'sprint_canyon', 'sprint_lakeside', 'offroad_stampede', 'sprint_summit', 'race_city'];

function emptySlot(name) {
  return {
    v: 1,
    name: name || '新存档',
    created: Date.now(),
    lastPlayed: Date.now(),
    playMs: 0,
    car: 'ferrari',
    owned: ['ferrari'],
    paint: {},
    achievements: [],
    speedStars: {},
    rainWin: false,
    daily: null,
    decals: {},
    decalOwned: [],
    credits: 0,
    odoTotal: 0,   // 累计里程（米）
    odoCarry: 0,   // 里程→积分的 <1000m 零头
    bests: BEST_KEYS.reduce((m, k) => { m[k] = null; return m; }, {}),
    summitSplits: null, // cumulative gate times from the fastest split-enabled summit run
    raceLog: {},   // {eventKey: {plays, wins, bestRank}}
    pos: null,     // {x, z, yaw} 最近自由漫游位置
    discovered: [], // P16.1 已发现地标 id
    tricks: { speedcam: {}, drift: {}, jump: {} }, // P16.2 微玩法最佳
  };
}

// 读档兜底：缺字段按默认补齐（老档/手改档都能进游戏）
function normalize(raw) {
  const d = { ...emptySlot(), ...(raw || {}) };
  d.name = typeof d.name === 'string' && d.name.trim() ? d.name.trim().slice(0, 12) : '存档';
  d.car = ids.has(d.car) ? d.car : 'ferrari';
  d.bests = { ...emptySlot().bests, ...Object.fromEntries(entries(d.bests).filter(([k, v]) =>
    BEST_KEYS.includes(k.replace(/_p11$/, '')) && (v === null || (Number.isFinite(v) && v > 0)))) };
  const splits = d.summitSplits;
  d.summitSplits = Array.isArray(splits) && splits.length === RACE_PROGRAM.sprint_summit.gates &&
    splits.every((t, i) => Number.isFinite(t) && t > (splits[i - 1] ?? 0)) ? splits.slice() : null;
  d.owned = [...new Set([...(Array.isArray(d.owned) ? d.owned.filter((id) => ids.has(id)) : []), d.car])];
  d.raceLog = Object.fromEntries(entries(d.raceLog).filter(([k, v]) => BEST_KEYS.includes(k) && object(v))
    .map(([k, v]) => {
      const win = hasWon(v);
      const wins = Math.max(+win, Math.floor(metric(v.wins)));
      const bestRank = win ? 1 : (Number.isInteger(v.bestRank) && v.bestRank >= 2 && v.bestRank <= 4 ? v.bestRank : 99);
      return [k, { ...v, plays: Math.max(wins, Math.floor(metric(v.plays))), wins, bestRank, win }];
    }));
  const pos = d.pos;
  d.pos = object(pos) && Number.isFinite(pos.x) && Math.abs(pos.x) <= 6000 && Number.isFinite(pos.z) &&
    Math.abs(pos.z) <= 6000 && Number.isFinite(pos.yaw) ? { x: pos.x, z: pos.z, yaw: pos.yaw } : null;
  d.paint = Object.fromEntries(Object.entries(d.paint || {}).filter(([id, value]) =>
    /^[a-z0-9]+$/.test(id) && typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)));
  d.discovered = Array.isArray(raw && raw.discovered) ? [...new Set(raw.discovered.filter((id) => typeof id === 'string'))] : [];
  const tr = (raw && raw.tricks) || {};
  d.tricks = { speedcam: { ...(tr.speedcam || {}) }, drift: { ...(tr.drift || {}) }, jump: { ...(tr.jump || {}) } };
  for (const k of Object.keys(d.tricks)) for (const [id, v] of Object.entries(d.tricks[k])) if (!(typeof v === 'number' && v > 0)) delete d.tricks[k][id];
  d.achievements = normalizeAchievements(d.achievements);
  d.daily = dailyState(d.daily);
  d.speedStars = Object.fromEntries(Object.entries(d.speedStars ?? {}).filter(([id, n]) => /^cam_\w+$/.test(id) && Number.isInteger(n) && n >= 1 && n <= 3));
  d.rainWin = d.rainWin === true;
  d.decalOwned = Array.isArray(d.decalOwned) ? DECALS.filter(({ id }) => d.decalOwned.includes(id)).map(({ id }) => id) : [];
  d.decals = Object.fromEntries(Object.entries(d.decals ?? {}).filter(([id, decal]) => d.owned.includes(id) && d.decalOwned.includes(decal)));
  d.credits = Math.floor(metric(d.credits));
  d.odoTotal = metric(d.odoTotal);
  d.odoCarry = metric(d.odoCarry, 999);
  d.playMs = metric(d.playMs);
  d.created = metric(d.created, 8.64e15);
  d.lastPlayed = metric(d.lastPlayed, 8.64e15);
  return d;
}

function safeGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
function safeSet(k, v) { try { localStorage.setItem(k, v); return true; } catch { return false; } }
function safeDel(k) { try { localStorage.removeItem(k); } catch { /* noop */ } }

export class SaveManager {
  constructor() {
    const n = parseInt(safeGet(LAST_KEY) ?? '-1', 10);
    this.lastSlot = Number.isInteger(n) && n >= 0 && n < MAX_SLOTS && this.read(n) ? n : -1;
  }

  // 槽位列表元数据（菜单卡片展示用，不反序列化整车库）
  listMeta() {
    const out = [];
    for (let i = 0; i < MAX_SLOTS; i++) {
      const raw = safeGet(SLOT_KEYS[i]);
      let data = null;
      try { if (raw) { const parsed = JSON.parse(raw); if (object(parsed)) data = normalize(parsed); } } catch { /* Keep unreadable slots occupied. */ }
      out.push({ id: i, exists: raw !== null, data });
    }
    return out;
  }

  // 读档（首次读取做全局纪录迁移：rg_best_* → 槽位 bests，迁移后清全局键防重复）
  read(i) {
    const raw = safeGet(SLOT_KEYS[i]);
    if (!raw) return null;
    let data;
    try { const parsed = JSON.parse(raw); if (!object(parsed)) return null; data = normalize(parsed); } catch { return null; }
    if (!data._migrated) {
      let moved = false;
      for (const k of BEST_KEYS) {
        if (data.bests[k] != null) continue;
        const g = parseFloat(safeGet(`rg_best_${k}`) || '');
        if (g > 0) { data.bests[k] = g; moved = true; }
        safeDel(`rg_best_${k}`);
      }
      if (moved || Object.keys(data.raceLog).length || data.odoTotal > 0) data._migrated = 1;
      else data._migrated = 1;
      this.write(i, data);
    }
    return data;
  }

  write(i, data) {
    data.lastPlayed = Date.now();
    return safeSet(SLOT_KEYS[i], JSON.stringify(data));
  }

  exportSlot(i) {
    const slot = this.read(i);
    return slot ? JSON.stringify({ format: backupFormat, version: 1, slot }, null, 2) : null;
  }

  importSlot(text) {
    if (typeof text !== 'string' || new TextEncoder().encode(text).length > MAX_BACKUP_BYTES) return { error: 'size' };
    let backup;
    try { backup = JSON.parse(text); } catch { return { error: 'format' }; }
    const slot = backup?.slot;
    if (backup?.format !== backupFormat || backup.version !== 1 || !object(slot) || slot.v !== 1 ||
        !ids.has(slot.car) || typeof slot.name !== 'string' || !Array.isArray(slot.owned)) return { error: 'format' };
    const id = this.listMeta().find((entry) => !entry.exists)?.id;
    if (id === undefined) return { error: 'full' };
    if (!this.write(id, { ...normalize(slot), _migrated: 1 })) return { error: 'storage' };
    return { id };
  }

  // 新档：放到第一个空槽；满则返回 -1
  createSlot(carId, paint = null) {
    const slots = this.listMeta();
    const id = slots.findIndex((s) => !s.exists);
    if (id < 0) return -1;
    const d = emptySlot();
    d.car = carId;
    d.owned = [carId];
    if (paint) d.paint[carId] = paint;
    d._migrated = 1;
    if (!this.write(id, d)) return -1;
    this.lastSlot = id;
    safeSet(LAST_KEY, String(id));
    return id;
  }

  // 把游戏运行时状态刷进槽位（game 侧字段为权威来源）
  writeFromGame(game) {
    if (game.slotId < 0) return false;
    const d = this.read(game.slotId) || emptySlot();
    d.car = game.carId;
    d.owned = game.owned.slice();
    d.paint = { ...game.paint };
    d.achievements = game.achievements.slice();
    d.speedStars = { ...game.speedStars };
    d.rainWin = game.rainWin;
    d.daily = game.daily;
    d.decals = { ...game.decals };
    d.decalOwned = game.decalOwned.slice();
    d.credits = game.credits;
    d.odoTotal = game.odoTotal;
    d.odoCarry = game.odoCarry;
    d.bests = { ...game.bests };
    d.summitSplits = game.summitSplits?.slice() ?? null;
    d.raceLog = { ...game.raceLog };
    d.discovered = Array.isArray(game.discovered) ? game.discovered.slice() : [];
    d.tricks = JSON.parse(JSON.stringify(game.tricks || { speedcam: {}, drift: {}, jump: {} }));
    d.playMs = game.playMs + (Date.now() - game._sessionStart);
    // 只在自由漫游时记录位置（比赛中的临时传送点不该成为存档出生点）
    if (game.mode === 'free' && game.state === 'running') {
      d.pos = { x: game.player.pos.x, z: game.player.pos.z, yaw: game.player.yaw };
    } else if (d.pos === null && game._savedPos) {
      d.pos = game._savedPos;
    }
    if (!this.write(game.slotId, d)) return false;
    this.lastSlot = game.slotId;
    safeSet(LAST_KEY, String(game.slotId));
    return true;
  }

  deleteSlot(i) { safeDel(SLOT_KEYS[i]); if (this.lastSlot === i) { this.lastSlot = -1; safeDel(LAST_KEY); } }
  renameSlot(i, name) { const d = this.read(i); if (d) { d.name = String(name).slice(0, 12) || '存档'; this.write(i, d); } }
}
