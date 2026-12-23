import { RACE_REWARDS } from './economy.js';

const ranked = Object.keys(RACE_REWARDS).filter((key) => RACE_REWARDS[key].firstWin);
const count = (map, test = Boolean) => Object.values(map ?? {}).filter(test).length;
const wins = (s) => Object.values(s.raceLog).reduce((n, r) => n + (r.wins || (r.win ? 1 : 0)), 0);
const levels = (prefix, rows, label, value) => rows.map(([n, reward]) =>
  ({ id: `${prefix}-${n}`, label: label(n), reward, met: (s) => value(s) >= n }));

export const ACHIEVEMENTS = [
  ...levels('wins', [[1, 30], [5, 45], [15, 65], [30, 90]], (n) => `累计夺冠 ${n} 次`, wins),
  ...levels('km', [[10, 20], [25, 35], [50, 50], [100, 75], [250, 120]], (n) => `累计行驶 ${n} km`, (s) => s.odoTotal / 1000),
  ...levels('landmarks', [[1, 15], [3, 35]], (n) => n === 3 ? '发现 3 处地标' : '发现第一处地标', (s) => s.discovered.length),
  ...levels('drift', [[40, 15], [90, 25], [160, 40]], (n) => `单次漂移达到 ${n} 分`, (s) => Math.max(0, ...Object.values(s.tricks.drift))),
  ...levels('jump', [[6, 15], [12, 25], [20, 40]], (n) => `单次跳远达到 ${n} m`, (s) => Math.max(0, ...Object.values(s.tricks.jump))),
  ...levels('speed', [[1, 25], [4, 65]], (n) => `${n} 处测速相机达到三星`, (s) => count(s.speedStars, (v) => v === 3)),
  ...levels('garage', [[3, 25], [6, 45], [11, 90]], (n) => `车库拥有 ${n} 辆车`, (s) => s.owned.length),
  { id: 'all-wins', label: '所有排名赛事夺冠', reward: 140, met: (s) => ranked.every((id) => s.raceLog[id]?.win || s.raceLog[id]?.wins > 0) },
  { id: 'rain-win', label: '雨天夺冠', reward: 40, met: (s) => s.rainWin },
  { id: 'all-events', label: '完成全部赛事', reward: 75, met: (s) => Object.keys(RACE_REWARDS).every((id) => s.raceLog[id]?.plays > 0) },
];

const daily = [
  ['road', '任意公路赛事完赛', 36, 1], ['race', '任意排名赛事夺冠', 55, 1],
  ['rain', '在雨天完成任意公路赛事', 52, 1], ['offroad', '完成湖东狂飙', 44, 1],
  ['trick', '完成 2 次星级路边挑战', 34, 2], ['drift', '完成一次星级漂移', 28, 1],
  ['speedcam', '完成一次星级测速', 28, 1], ['jump', '完成一次星级跳远', 32, 1],
  ['distance', '累计行驶 5 km', 32, 5000], ['long-drive', '累计行驶 9 km', 48, 9000],
].map(([id, label, reward, target]) => ({ id, label, reward, target }));
const dailyGroups = [daily.slice(0, 4), daily.slice(4, 8), daily.slice(8)];

export function localDay(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function dailyGoals(day) {
  let seed = 2166136261;
  for (const c of day) seed = Math.imul(seed ^ c.charCodeAt(0), 16777619);
  return dailyGroups.map((group) => {
    seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
    return group[(seed >>> 0) % group.length];
  });
}

export function dailyState(state, day = localDay()) {
  if (state?.day !== day) return { day, values: {}, claimed: [] };
  const goals = dailyGoals(day);
  return { day, values: Object.fromEntries(goals.map(({ id, target }) => {
    const v = state.values?.[id];
    return [id, Number.isFinite(v) ? Math.max(0, Math.min(v, target)) : 0];
  })), claimed: Array.isArray(state.claimed) ? goals.filter(({ id }) => state.claimed.includes(id)).map(({ id }) => id) : [] };
}

export function applyDaily(state, event, day = localDay()) {
  if (state?.day !== day) state = dailyState(null, day);
  let reward = 0;
  for (const goal of dailyGoals(day)) {
    if (state.claimed.includes(goal.id)) continue;
    const n = event[goal.id];
    if (!(n > 0)) continue;
    const value = state.values[goal.id] = Math.min(goal.target, (state.values[goal.id] ?? 0) + n);
    if (value >= goal.target) { state.claimed.push(goal.id); reward += goal.reward; }
  }
  return { state, reward };
}

export function normalizeAchievements(value) {
  return Array.isArray(value) ? ACHIEVEMENTS.filter(({ id }) => value.includes(id)).map(({ id }) => id) : [];
}
